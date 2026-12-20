import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, unlink, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openBookcase, nextFragment, countCodePoints, DEFAULT_SEGMENT,
  AmbiguousBookError, BookChangedError, BookNotFoundError, BookmarkInvalidError,
  InvalidTransitionError, NoCurrentBookError, NoLastReadingError, ReadingPausedError,
  RecommendationNotFoundError, StateCorruptError, ValidationError,
} from '../lib/index.js';

const code = error => error?.code;

async function fixture(files = {}, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-test-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(libraryDir, name), content, 'utf8');
  let tick = 0;
  let serial = 0;
  const app = await openBookcase({
    libraryDir, dataDir, now: () => `2026-12-20T00:00:${String(tick++).padStart(2, '0')}.000Z`,
    makeId: () => String(++serial), ...options,
  });
  const state = async () => JSON.parse(await readFile(path.join(dataDir, 'bookcase-state.json'), 'utf8'));
  return { root, libraryDir, dataDir, app, reader: app.reader, owner: app.owner, state, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('本地 TXT：只收顶层文本、去 BOM、换行规范化、原文件不改', async () => {
  const original = '\uFEFF第一段\r\n第二段\r\n';
  const fx = await fixture({ '甲.txt': original, '乙.TXT': '乙书正文', '不算.md': '忽略' });
  try {
    await mkdir(path.join(fx.libraryDir, '子目录.txt'), { recursive: true });
    const books = await fx.reader.listBooks();
    assert.deepEqual(books.map(b => b.title), ['乙', '甲']);
    assert.ok(books.every(b => b.source.kind === 'local-txt'));
    const first = await fx.reader.readNext({ book: '甲' });
    assert.equal(first.text, '第一段\n第二段\n');
    assert.equal(first.finished, true);
    assert.equal(first.progress.charsRead, countCodePoints('第一段\n第二段\n'));
    assert.equal(first.totalChars, first.progress.charsRead);
    assert.equal(await readFile(path.join(fx.libraryDir, '甲.txt'), 'utf8'), original);
  } finally { await fx.cleanup(); }
});

test('默认分段：向 1200 字靠并取最近自然段尾，连续读完不重不漏', () => {
  assert.deepEqual({ ...DEFAULT_SEGMENT }, { target: 1200, max: 1500, min: 900 });
  const text = ('甲'.repeat(300) + '\n').repeat(10);
  let offset = 0;
  let textOut = '';
  let countOut = 0;
  const chunks = [];
  for (let guard = 0; guard < 20; guard++) {
    const part = nextFragment(text, offset);
    if (!part.text) break;
    assert.ok(part.count <= 1500);
    assert.ok(part.finished || part.count >= 900); // 只有全书最后不足一段时才允许短于下限。
    chunks.push(part.count);
    textOut += part.text;
    countOut += part.count;
    offset = part.end;
    assert.equal(part.finished, offset === text.length);
    if (part.finished) break;
  }
  assert.deepEqual(chunks, [1204, 1204, 602]);
  assert.equal(textOut, text);
  assert.equal(countOut, countCodePoints(text));
});

test('没有自然段时按上限切，且绝不在 emoji 两个 UTF-16 单元之间切', () => {
  const text = '😀' + '汉'.repeat(2000);
  const first = nextFragment(text, 0);
  assert.equal(first.count, 1500);
  assert.equal(Array.from(first.text).length, 1500);
  assert.equal(Array.from(first.text)[0], '😀');
  assert.equal(first.finished, false);
  const second = nextFragment(text, first.end);
  assert.equal(first.text + second.text, text);
  assert.equal(second.finished, true);
  assert.throws(() => nextFragment(text, 1), error => code(error) === 'BOOKMARK_INVALID');
});

test('还可按显式参数分段，并拒绝不合法边界', () => {
  assert.deepEqual(nextFragment('abcdefghij', 0, { target: 4, max: 6, min: 2 }), { start: 0, end: 6, text: 'abcdef', count: 6, finished: false });
  assert.throws(() => nextFragment('abc', 0, { min: 9, target: 5, max: 6 }), ValidationError);
});

test('新书架从零开始：上/下卷不混淆，各本进度独立，当前书自动记住', async () => {
  const upper = ('上册文字'.repeat(20) + '\n').repeat(20);
  const lower = ('下册另一段'.repeat(20) + '\n').repeat(20);
  const fx = await fixture({
    '《长夜行》（测试卷）  上.txt': upper,
    '《长夜行》（测试卷）  下.txt': lower,
    '另一本.txt': '另一本的正文。',
  });
  try {
    assert.equal(existsSync(path.join(fx.dataDir, 'bookcase-state.json')), false);
    await assert.rejects(fx.reader.readNext(), error => code(error) === 'NO_CURRENT_BOOK');
    await assert.rejects(fx.reader.readNext({ book: '长夜行' }), error => {
      return code(error) === 'AMBIGUOUS_BOOK' && error.candidates.length === 2;
    });
    const fresh = await fx.owner.shelf();
    assert.equal(fresh.enabled, true);
    assert.ok(fresh.books.every(book => book.progress.charsRead === 0 && book.status === 'unread'));
    assert.equal(fresh.books.find(book => book.title.includes('上')).progress.totalChars, countCodePoints(upper));

    const a = await fx.reader.readNext({ book: '长夜行上' });
    assert.ok(a.text.startsWith('上册文字'));
    assert.ok(a.text.length > 100);
    assert.equal(a.progress.charsRead, a.readChars);
    const b = await fx.reader.readNext({ book: '长夜行下册' }).catch(error => error);
    assert.equal(code(b), 'BOOK_NOT_FOUND'); // 查询故意宽松，但不能把“下册”当“下”。
    const down = await fx.reader.readNext({ book: '长夜行 下' });
    assert.ok(down.text.startsWith('下册另一段'));
    assert.notEqual(down.book.id, a.book.id);
    assert.equal((await fx.state()).currentBookId, down.book.id);

    let shelf = await fx.owner.shelf();
    const upRow = shelf.books.find(book => book.id === a.book.id);
    const downRow = shelf.books.find(book => book.id === down.book.id);
    assert.equal(upRow.progress.charsRead, a.progress.charsRead);
    assert.equal(downRow.progress.charsRead, down.progress.charsRead);
    assert.equal(shelf.currentBookId, down.book.id);

    const continued = await fx.reader.readNext();
    assert.equal(continued.book.id, down.book.id);
    assert.ok(down.text + continued.text === lower.slice(0, down.text.length + continued.text.length));
  } finally { await fx.cleanup(); }
});

test('重看上一段不推进；关开关后两样都不能读；换实例后进度和开关都在', async () => {
  const content = ('长书第一段'.repeat(100) + '\n').repeat(15);
  const fx = await fixture({ '长书.txt': content });
  try {
    const first = await fx.reader.readNext({ book: '长书' });
    assert.equal(first.finished, false);
    const before = await fx.state();
    const file = path.join(fx.dataDir, 'bookcase-state.json');
    const mtime = (await stat(file)).mtimeMs;
    const again = await fx.reader.rereadLast();
    assert.equal(again.text, first.text);
    assert.equal(again.progressed, false);
    assert.equal(again.reread, true);
    assert.deepEqual(await fx.state(), before);
    assert.equal((await stat(file)).mtimeMs, mtime);

    assert.deepEqual(await fx.owner.setReadingEnabled(false), { enabled: false });
    const paused = await fx.state();
    await assert.rejects(fx.reader.readNext(), error => code(error) === 'READING_PAUSED');
    await assert.rejects(fx.reader.rereadLast(), error => code(error) === 'READING_PAUSED');
    assert.deepEqual(await fx.state(), paused);

    const reopened = await openBookcase({ libraryDir: fx.libraryDir, dataDir: fx.dataDir });
    assert.equal((await reopened.reader.shelf()).enabled, false);
    await assert.rejects(reopened.reader.readNext(), error => code(error) === 'READING_PAUSED');
    await reopened.owner.setReadingEnabled(true);
    const second = await reopened.reader.readNext();
    assert.notEqual(second.progress.charsRead, first.progress.charsRead);
    assert.equal(second.text, nextFragment(content, first.text.length).text);
  } finally { await fx.cleanup(); }
});

test('短书一次读完；读完后重复调用不重复返回、不推过头；重看仍可看最后一段', async () => {
  const text = '短书的全部正文。\n';
  const fx = await fixture({ '短书.txt': text });
  try {
    const first = await fx.reader.readNext({ book: '短书' });
    assert.equal(first.text, text);
    assert.equal(first.finished, true);
    assert.equal(first.alreadyFinished, false);
    const saved = await fx.state();
    const second = await fx.reader.readNext();
    assert.equal(second.text, '');
    assert.equal(second.finished, true);
    assert.equal(second.alreadyFinished, true);
    assert.equal(second.progressed, false);
    assert.equal(second.readChars, 0);
    assert.deepEqual(await fx.state(), saved);
    const again = await fx.reader.rereadLast();
    assert.equal(again.text, text);
    assert.equal(again.finished, true);
    assert.equal((await fx.owner.shelf()).books[0].status, 'finished');
  } finally { await fx.cleanup(); }
});

test('原书改过、删除或书签坏掉：不返回正文、不悄悄推进书签', async () => {
  const text = ('原书第一段'.repeat(150) + '\n').repeat(4);
  const fx = await fixture({ '会变.txt': text });
  try {
    const first = await fx.reader.readNext({ book: '会变' });
    assert.equal(first.finished, false);
    const saved = await fx.state();
    await writeFile(path.join(fx.libraryDir, '会变.txt'), '改' + text.slice(1), 'utf8');
    await assert.rejects(fx.reader.readNext(), error => code(error) === 'BOOK_CHANGED');
    await assert.rejects(fx.reader.rereadLast(), error => code(error) === 'BOOK_CHANGED');
    assert.deepEqual(await fx.state(), saved);
    const changed = await fx.owner.shelf();
    assert.equal(changed.books[0].status, 'changed');
    assert.equal(changed.books[0].progress.charsRead, first.readChars);

    await unlink(path.join(fx.libraryDir, '会变.txt'));
    await assert.rejects(fx.reader.readNext(), error => code(error) === 'BOOK_NOT_FOUND');
    assert.deepEqual(await fx.state(), saved);
  } finally { await fx.cleanup(); }
});

test('锚点对不上会报书签无效，不靠位置盲读', async () => {
  const fx = await fixture({ '书.txt': ('段落文字'.repeat(50) + '\n').repeat(8) });
  try {
    await fx.reader.readNext({ book: '书' });
    const file = path.join(fx.dataDir, 'bookcase-state.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    const id = Object.keys(saved.books)[0];
    saved.books[id].anchor = '0'.repeat(64);
    await writeFile(file, JSON.stringify(saved), 'utf8');
    const reopened = await openBookcase({ libraryDir: fx.libraryDir, dataDir: fx.dataDir });
    const snapshot = await reopened.reader.shelf();
    assert.equal(snapshot.books[0].status, 'reading');
    await assert.rejects(reopened.reader.readNext(), error => code(error) === 'BOOKMARK_INVALID');
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), saved);
  } finally { await fx.cleanup(); }
});

test('坏状态文件如实报错，不自动清空进度', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-corrupt-'));
  try {
    const libraryDir = path.join(root, 'library');
    const dataDir = path.join(root, 'data');
    await mkdir(libraryDir, { recursive: true });
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, 'bookcase-state.json'), '{broken', 'utf8');
    await assert.rejects(openBookcase({ libraryDir, dataDir }), error => code(error) === 'STATE_CORRUPT');
    assert.equal(await readFile(path.join(dataDir, 'bookcase-state.json'), 'utf8'), '{broken');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('并发读请求串行，不会返回重复段落或覆盖进度', async () => {
  const text = ('并发测试段落'.repeat(100) + '\n').repeat(10);
  const fx = await fixture({ '并发书.txt': text });
  try {
    const [a, b] = await Promise.all([fx.reader.readNext({ book: '并发书' }), fx.reader.readNext()]);
    // 这本书内容周期性重复，两段字面可能相同；真正要验的是第二次从第一次的末尾接着取。
    assert.ok(a.readChars > 0 && b.readChars > 0);
    assert.equal(b.progress.charsRead, a.progress.charsRead + b.readChars);
    assert.equal(a.text.length + b.text.length, b.progress.charsRead);
    assert.equal(b.progress.charsRead, (await fx.owner.shelf()).books[0].progress.charsRead);
  } finally { await fx.cleanup(); }
});

test('推荐：只有她能登记和表态，只有主人侧能同意、拒绝、撤回', async () => {
  let downloads = 0;
  const fetchImpl = async () => { downloads++; return new Response('GitHub 公开文件里的新书正文。', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }); };
  const fx = await fixture({ '本地书.txt': '原本就在书架的书。' }, { fetchImpl });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('登记推荐绝不应联网'); };
  try {
    assert.equal(Object.isFrozen(fx.reader), true);
    assert.equal('approveRecommendation' in fx.reader, false);
    assert.equal('setReadingEnabled' in fx.reader, false);
    const rec = await fx.reader.recordRecommendation({
      title: '某本 GitHub 上的书', url: 'https://github.com/example/books/blob/main/book.txt',
      note: '她也许爱看这本。',
    });
    assert.equal(rec.id, 'rec-1');
    assert.equal(rec.status, 'awaiting_response');
    assert.deepEqual(rec.reference, { kind: 'external-url', url: 'https://github.com/example/books/blob/main/book.txt' });
    assert.equal(rec.note, '她也许爱看这本。');
    assert.deepEqual(rec.history.map(e => [e.actor, e.action]), [['reader', 'recorded_owner_recommendation']]);

    await assert.rejects(fx.owner.approveRecommendation(rec.id), error => code(error) === 'INVALID_RECOMMENDATION_TRANSITION');
    let next = await fx.reader.respondRecommendation(rec.id, true);
    assert.equal(next.status, 'interested');
    assert.equal(next.history.at(-1).actor, 'reader');
    next = await fx.owner.approveRecommendation(rec.id);
    assert.equal(next.status, 'approved');
    assert.equal(next.history.at(-1).actor, 'owner');
    assert.equal(next.history.at(-1).action, 'owner_approve');
    assert.equal(next.delivery.state, 'installed');
    assert.equal(downloads, 1, '只有主人点同意才下载一次');
    await assert.rejects(fx.reader.respondRecommendation(rec.id, false), error => code(error) === 'INVALID_RECOMMENDATION_TRANSITION');
    assert.equal(await fx.owner.isApprovedForReading(rec.id), true);

    const reopened = await openBookcase({ libraryDir: fx.libraryDir, dataDir: fx.dataDir, fetchImpl });
    assert.equal((await reopened.owner.recommendations())[0].status, 'approved');
    await assert.rejects(reopened.owner.revokeRecommendation(rec.id), error => code(error) === 'INVALID_RECOMMENDATION_TRANSITION');
    assert.equal((await reopened.owner.recommendations())[0].status, 'approved', '已经下载入柜的记录不能用撤回推荐假装删除文件');
    assert.equal(downloads, 1);
    const localRec = await reopened.reader.recordRecommendation({ book: '本地书', note: '书架上已有的这本' });
    await reopened.reader.respondRecommendation(localRec.id, true);
    assert.equal((await reopened.owner.approveRecommendation(localRec.id)).status, 'approved');
    const revoked = await reopened.owner.revokeRecommendation(localRec.id);
    assert.equal(revoked.status, 'revoked');
    assert.equal(revoked.history.at(-1).action, 'owner_revoke');
    assert.equal(await reopened.owner.isApprovedForReading(localRec.id), false);
    await reopened.reader.recordRecommendation({ title: '口头提起的旧规则书' });
    await assert.rejects(reopened.reader.respondRecommendation(rec.id, true), error => code(error) === 'INVALID_RECOMMENDATION_TRANSITION');
    await assert.rejects(reopened.owner.revokeRecommendation('missing'), error => code(error) === 'RECOMMENDATION_NOT_FOUND');
  } finally { globalThis.fetch = originalFetch; await fx.cleanup(); }
});

test('推荐补充：可暂不感兴趣再改主意；主人可拒绝；本地已有书照常自由读', async () => {
  const fx = await fixture({ '本地书.txt': ('本地书正文'.repeat(200) + '\n').repeat(5) });
  try {
    const urlRec = await fx.reader.recordRecommendation({ title: '网页书', url: 'https://example.com/read/1' });
    let r = await fx.reader.respondRecommendation(urlRec.id, false);
    assert.equal(r.status, 'not_interested');
    r = await fx.reader.respondRecommendation(urlRec.id, true);
    assert.equal(r.status, 'interested');
    assert.deepEqual(r.history.map(e => e.action), ['recorded_owner_recommendation', 'declined_interest', 'expressed_interest']);
    const declined = await fx.owner.declineRecommendation(urlRec.id);
    assert.equal(declined.status, 'declined');
    assert.equal(declined.history.at(-1).actor, 'owner');

    const localRec = await fx.reader.recordRecommendation({ book: '本地书', note: '这本就在她书架。' });
    assert.equal(localRec.reference.kind, 'local-book');
    assert.equal(await fx.owner.isApprovedForReading(localRec.id), false);
    const read = await fx.reader.readNext({ book: '本地书' });
    assert.ok(read.readChars > 0); // 原书架的既有四本不走审批；新外部内容以后才由书源查批准。
    const titleOnly = await fx.reader.recordRecommendation({ title: '朋友口头提过的一本纸书' });
    assert.deepEqual(titleOnly.reference, { kind: 'title-only' });

    await assert.rejects(fx.reader.recordRecommendation({}), ValidationError);
    await assert.rejects(fx.reader.recordRecommendation({ title: 'x', url: 'file:///etc/passwd' }), ValidationError);
    await assert.rejects(fx.reader.respondRecommendation(urlRec.id, true), error => code(error) === 'INVALID_RECOMMENDATION_TRANSITION');
    await assert.rejects(fx.reader.respondRecommendation('missing', true), error => code(error) === 'RECOMMENDATION_NOT_FOUND');
  } finally { await fx.cleanup(); }
});

test('还没重看过就重看、以及对不存在的书操作会明确报错', async () => {
  const fx = await fixture({ '一本书.txt': '正文' });
  try {
    await assert.rejects(fx.reader.rereadLast(), error => code(error) === 'NO_LAST_READING');
    await assert.rejects(fx.reader.readNext({ book: '根本没这本' }), error => code(error) === 'BOOK_NOT_FOUND');
    await assert.rejects(fx.owner.setReadingEnabled('yes'), ValidationError);
  } finally { await fx.cleanup(); }
});
