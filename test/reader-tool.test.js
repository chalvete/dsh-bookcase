import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  openBookcase, createReaderToolSpec, READER_TOOL_NAME, READER_TOOL_ACTIONS,
} from '../lib/index.js';

async function fixture(files, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-tool-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(libraryDir, name), content, 'utf8');
  let serial = 0;
  const app = await openBookcase({ libraryDir, dataDir, makeId: () => String(++serial), ...options });
  return { root, libraryDir, dataDir, app, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('工具规格：一个 bookcase 工具、含写读改撤心愿的动作、有输出渲染，不含批准或回应入口', async () => {
  const fx = await fixture({ '测试书.txt': '测试书正文。' });
  try {
    const spec = createReaderToolSpec(fx.app);
    assert.equal(READER_TOOL_NAME, 'bookcase');
    assert.equal(spec.name, READER_TOOL_NAME);
    assert.deepEqual(spec.parameters.action.enum, [...READER_TOOL_ACTIONS]);
    assert.deepEqual([...READER_TOOL_ACTIONS], ['shelf', 'read', 'reread_last', 'resume', 'recommend', 'recommendations', 'interest', 'wish', 'wishes', 'wish_edit', 'wish_withdraw', 'reflect', 'annotate', 'notes', 'note_edit', 'note_delete']);
    assert.equal(spec.output.schema.type, 'string');
    assert.ok(spec.description.includes('不要用 bash'));
    assert.ok(spec.description.length < 500, '常驻工具说明要短，避免每轮白占很多 token');
    assert.equal(typeof spec.execute, 'function');
    assert.equal('approveRecommendation' in fx.app.reader, false);
    assert.equal('register' in spec, false);
  } finally { await fx.cleanup(); }
});

test('读书动作：书架→读→接着读→重看，工具返回正文和进度，暂停后明确拒绝', async () => {
  const text = ('窗外有风，书页翻了一面。'.repeat(25) + '\n').repeat(8);
  const fx = await fixture({ '长故事.txt': text });
  try {
    const tool = createReaderToolSpec(fx.app);
    let message = await tool.execute({ action: 'read' });
    assert.match(message, /没有正在读的书/);
    message = await tool.execute({ action: 'shelf' });
    assert.match(message, /长故事/);
    assert.match(message, /unread/);
    message = await tool.execute({ action: 'read', book: '长故事' });
    const first = await fx.app.owner.shelf();
    assert.ok(first.books[0].progress.charsRead > 0);
    assert.ok(message.includes(first.books[0].title));
    assert.ok(message.includes('这一段读完了'));
    assert.ok(message.includes('不要用 bash') === false);
    assert.ok(message.length > first.books[0].progress.charsRead);

    const before = first.books[0].progress.charsRead;
    message = await tool.execute({ action: 'reread_last' });
    assert.match(message, /重看上一段（书签没有动）/);
    assert.equal((await fx.app.owner.shelf()).books[0].progress.charsRead, before);
    message = await tool.execute({ action: 'read' });
    const after = (await fx.app.owner.shelf()).books[0].progress.charsRead;
    assert.ok(after > before);
    assert.ok(message.includes(`累计已读 ${after}/`));

    await fx.app.owner.setReadingEnabled(false);
    const closed = await tool.execute({ action: 'read' });
    assert.match(closed, /没办成/);
    assert.match(closed, /读书现在关着/);
    assert.equal((await fx.app.owner.shelf()).books[0].progress.charsRead, after);
    assert.match(await tool.execute({ action: 'shelf' }), /关着/);
  } finally { await fx.cleanup(); }
});

test('未知动作、歧义书名和读完结尾都转为清楚的话，不抛给模型一堆栈', async () => {
  const fx = await fixture({ '某书 上.txt': '上册极短正文。', '某书 下.txt': '下册极短正文。' });
  try {
    const tool = createReaderToolSpec(fx.app);
    assert.match(await tool.execute({ action: 'approve', id: 'rec-1' }), /没有“approve”这个动作/);
    assert.match(await tool.execute({ action: 'read', book: '某书' }), /对应不止一本书/);
    assert.match(await tool.execute({ action: 'read', book: '某书 上' }), /已读到这本的结尾/);
    assert.match(await tool.execute({ action: 'read' }), /已经读到结尾了/);
    assert.match(await tool.execute({ action: 'reread_last' }), /上册极短正文/);
  } finally { await fx.cleanup(); }
});

test('推荐工具：她只能登记与表态、没有批准动作；主人点同意后才由主人侧下载入柜', async () => {
  let downloads = 0;
  const fetchImpl = async () => { downloads++; return new Response('GitHub 上这本书公开的正文。', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }); };
  const fx = await fixture({ '本地书.txt': '本地书正文。' }, { fetchImpl });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('书柜工具不应发起网络请求'); };
  try {
    const tool = createReaderToolSpec(fx.app);
    assert.match(await tool.execute({ action: 'recommendations' }), /空的/);
    const recorded = await tool.execute({
      action: 'recommend', title: 'GitHub 上的一本书',
      url: 'https://github.com/example/library/blob/main/novel.txt', note: '主人说这本也许合你口味。',
    });
    assert.match(recorded, /rec-1/);
    let records = await fx.app.reader.recommendations();
    assert.equal(records[0].status, 'awaiting_response');
    assert.equal(records[0].note, '主人说这本也许合你口味。');
    assert.match(await tool.execute({ action: 'recommendations' }), /等你表态/);

    let message = await tool.execute({ action: 'interest', id: 'rec-1', interested: true });
    assert.match(message, /你对《GitHub 上的一本书》感兴趣/);
    assert.equal((await fx.app.reader.recommendations())[0].status, 'interested');
    assert.equal(await fx.app.owner.isApprovedForReading('rec-1'), false);
    assert.match(await tool.execute({ action: 'approve', id: 'rec-1' }), /没有“approve”这个动作/);
    assert.equal((await fx.app.reader.recommendations())[0].status, 'interested');
    assert.match(await tool.execute({ action: 'read', book: 'GitHub 上的一本书' }), /找不到/);
    assert.equal((await fx.app.owner.shelf()).books.length, 1);
    assert.equal(downloads, 0, '她登记、感兴趣或尝试调用不存在的 approve，都不会联网下载');

    const approvedRecord = await fx.app.owner.approveRecommendation('rec-1');
    assert.equal(downloads, 1);
    assert.equal(approvedRecord.delivery.state, 'installed');
    assert.equal((await fx.app.owner.shelf()).books.some(book => book.title === 'novel'), true);
    message = await tool.execute({ action: 'interest', id: 'rec-1', interested: false });
    assert.match(message, /没办成/);
    assert.match(await tool.execute({ action: 'recommendations' }), /主人已同意/);
    message = await tool.execute({ action: 'interest', id: 'rec-1', interested: true });
    assert.match(message, /没办成/);
    records = await fx.app.owner.recommendations();
    assert.equal(records[0].status, 'approved');

    const second = await tool.execute({ action: 'recommend', title: '只在聊天提起的书' });
    assert.match(second, /rec-2/);
    assert.match(await tool.execute({ action: 'interest', id: 'rec-2', interested: false }), /现在不想看/);
    assert.equal((await fx.app.owner.recommendations())[1].status, 'not_interested');
  } finally { globalThis.fetch = originalFetch; await fx.cleanup(); }
});
