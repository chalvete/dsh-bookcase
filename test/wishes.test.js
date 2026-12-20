import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openBookcase, startOwnerApi, freshState, ValidationError, ImportError, WishError, WishNotFoundError,
} from '../lib/index.js';

const code = error => error?.code;
const baseInput = { title: '风从旧车站吹来', url: 'https://example.com/novel/123', reason: '站台的描写让我想起小时候等末班车。' };

async function fixture(files = {}, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-wishes-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(libraryDir, name), content, 'utf8');
  let serial = 0;
  let clock = Date.parse('2026-12-20T19:00:00.000Z');
  const app = await openBookcase({
    libraryDir, dataDir, now: () => new Date(clock += 1000),
    makeId: () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`,
    logger: { warn() {} }, ...options,
  });
  return {
    root, libraryDir, dataDir, app, reader: app.reader, owner: app.owner,
    state: async () => { try { return JSON.parse(await readFile(path.join(dataDir, 'bookcase-state.json'), 'utf8')); } catch (error) { if (error?.code === 'ENOENT') return freshState(); throw error; } },
    cleanup: async () => { await app.close().catch(() => {}); await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 }); },
  };
}

test('她的心愿由她亲手写必填三项；读书工具只能写、查、改、撤，不能回应、附书或清空', async () => {
  const fx = await fixture();
  try {
    for (const name of ['listWishes', 'respondWish', 'clearWithdrawnWishes', 'attachLocalToWish', 'attachGithubToWish']) assert.equal(name in fx.reader, false, name);
    for (const name of ['wishes', 'writeWish', 'editWish', 'withdrawWish']) assert.equal(typeof fx.reader[name], 'function', name);
    for (const input of [{}, { ...baseInput, title: '  ' }, { ...baseInput, reason: '' }, { ...baseInput, reason: 3 }, { ...baseInput, url: '只是书名没有链接' }, { ...baseInput, url: 'ftp://example.com/book.txt' }, { ...baseInput, url: 'https://name:secret@example.com/book.txt' }, { ...baseInput, title: '长'.repeat(301) }]) {
      await assert.rejects(fx.reader.writeWish(input), ValidationError);
    }
    assert.equal((await fx.state()).wishes.length, 0);
    const wish = await fx.reader.writeWish({ ...baseInput, title: '  风从旧车站吹来  ', reason: '  站台的描写让我想起小时候等末班车。  ' });
    assert.equal(wish.id, 'wish-00000000-0000-4000-8000-000000000001');
    assert.equal(wish.title, '风从旧车站吹来'); assert.equal(wish.reason, '站台的描写让我想起小时候等末班车。');
    assert.equal(wish.url, 'https://example.com/novel/123'); assert.equal(wish.status, 'awaiting_owner');
    assert.equal(wish.ownerReply, null); assert.equal(wish.attached, null); assert.equal(Object.hasOwn(wish, 'revision'), false);
    assert.deepEqual(wish.history.map(item => item.action), ['wish_created']);
    assert.equal((await fx.reader.wishes()).length, 1); assert.equal((await fx.owner.listWishes()).length, 1);
    await assert.rejects(fx.reader.writeWish(baseInput), error => error instanceof WishError && code(error) === 'WISH_CONFLICT');
    assert.equal((await fx.state()).wishes.length, 1, '同一来源还没结束时不许重复堆卡');
    assert.equal((await fx.app.budget.snapshot()).calls ?? 0, 0, '写心愿不调用模型');
  } finally { await fx.cleanup(); }
});

test('她的卡实现前可改可撤；改了内容要请主人重看，旧回复进历史不当成对新内容的答复', async () => {
  const fx = await fixture();
  try {
    const wish = await fx.reader.writeWish(baseInput);
    let updated = await fx.owner.respondWish(wish.id, { status: 'accepted', reply: '  主人记下了，慢慢找。  ' });
    assert.equal(updated.ownerReply, '主人记下了，慢慢找。'); assert.equal(updated.status, 'accepted');
    updated = await fx.reader.editWish(wish.id, { title: '风从旧车站吹来（上册）', url: 'https://example.com/novel/123?edition=1', reason: '我改主意了，更想读上册。' });
    assert.equal(updated.status, 'awaiting_owner'); assert.equal(updated.ownerReply, null); assert.equal(updated.repliedAt, null); assert.equal(updated.respondedAt, null);
    assert.deepEqual({ title: updated.title, url: updated.url, reason: updated.reason }, { title: '风从旧车站吹来（上册）', url: 'https://example.com/novel/123?edition=1', reason: '我改主意了，更想读上册。' });
    assert.equal((await fx.state()).wishes[0].revision, 2);
    const superseded = updated.history.find(item => item.action === 'wish_edited' && item.supersededReply);
    assert.equal(superseded.supersededReply, '主人记下了，慢慢找。');
    const length = updated.history.length;
    assert.deepEqual(await fx.reader.editWish(wish.id, {}), updated, '没有改字不重置回应');
    assert.equal((await fx.reader.editWish(wish.id, {})).history.length, length);
    await fx.owner.respondWish(wish.id, { status: 'deferred', reply: '这次先不找了。' });
    updated = await fx.reader.withdrawWish(wish.id);
    assert.equal(updated.status, 'withdrawn'); assert.ok(updated.closedAt); assert.equal(updated.ownerReply, '这次先不找了。');
    await assert.rejects(fx.reader.editWish(wish.id, { title: '改不回来' }), error => error instanceof WishError && /撤回/.test(error.message));
    await assert.rejects(fx.reader.withdrawWish(wish.id), WishError);
    await assert.rejects(fx.owner.respondWish(wish.id, { reply: '再补一句' }), error => error instanceof WishError && /撤回/.test(error.message));
    await assert.rejects(fx.owner.attachLocalToWish(wish.id, { filename: 'a.txt', bytes: Buffer.from('她已撤愿，不会偷偷附上。') }), WishError);
    assert.deepEqual((await fx.reader.listBooks()).length, 0);
    const again = await fx.reader.writeWish({ title: '重新写一张', url: 'https://example.com/another', reason: '撤回以后又想要了，可以重新许愿。' });
    assert.equal(again.status, 'awaiting_owner');
  } finally { await fx.cleanup(); }
});

test('撤愿灰卡最多自动留最近十张，旧的自动挤掉；主人可确认后手动清空，不碰书和费用', async () => {
  const fx = await fixture();
  try {
    const ids = [];
    for (let i = 1; i <= 12; i++) {
      const wish = await fx.reader.writeWish({ ...baseInput, title: '心愿' + String(i).padStart(2, '0'), url: 'https://example.com/wish/' + i });
      ids.push(wish.id); await fx.reader.withdrawWish(wish.id);
      assert.equal((await fx.owner.listWishes()).length, Math.min(i, 10));
    }
    let remains = await fx.owner.listWishes();
    assert.deepEqual(remains.map(item => item.title), Array.from({ length: 10 }, (_, i) => '心愿' + String(i + 3).padStart(2, '0')));
    assert.equal(remains.every(item => item.status === 'withdrawn'), true);
    for (const wrong of [{}, { confirm: false }, { confirm: 'true' }]) await assert.rejects(fx.owner.clearWithdrawnWishes(wrong), /确认/);
    assert.equal((await fx.owner.listWishes()).length, 10);
    assert.deepEqual(await fx.owner.clearWithdrawnWishes({ confirm: true }), { removed: 10 });
    assert.deepEqual(await fx.owner.listWishes(), []); assert.deepEqual(await fx.owner.clearWithdrawnWishes({ confirm: true }), { removed: 0 });
    assert.equal((await fx.reader.listBooks()).length, 0);
    assert.equal((await fx.app.budget.snapshot()).calls ?? 0, 0);
    await fx.reader.writeWish({ title: '清空灰卡后还能重新写', url: 'https://example.com/new', reason: '这次不是撤回，是真想读。' });
  } finally { await fx.cleanup(); }
});

test('主人回应：可写留言、收下、这次先不找并互相改；实现后状态锁住但留言还能改，空话和错状态被拒', async () => {
  const fx = await fixture();
  try {
    const wish = await fx.reader.writeWish(baseInput);
    await assert.rejects(fx.owner.respondWish(wish.id, {}), ValidationError);
    await assert.rejects(fx.owner.respondWish(wish.id, { status: 'fulfilled' }), ValidationError);
    await assert.rejects(fx.owner.respondWish('wish-00000000-0000-4000-8000-000000000099', { status: 'accepted' }), WishNotFoundError);
    let updated = await fx.owner.respondWish(wish.id, { reply: '  我先看看有没有能读的版本。  ' });
    assert.equal(updated.status, 'awaiting_owner'); assert.equal(updated.ownerReply, '我先看看有没有能读的版本。'); assert.ok(updated.repliedAt); assert.equal(updated.respondedAt, null);
    const replyAt = updated.repliedAt;
    updated = await fx.owner.respondWish(wish.id, { status: 'accepted', reply: '我先看看有没有能读的版本。' });
    assert.equal(updated.status, 'accepted'); assert.ok(updated.respondedAt); assert.equal(updated.repliedAt, replyAt, '同一个留言未改时间不伪造改动');
    const acceptedAt = updated.respondedAt;
    updated = await fx.owner.respondWish(wish.id, { reply: '找到了，正在核对文件。' });
    assert.equal(updated.status, 'accepted'); assert.equal(updated.ownerReply, '找到了，正在核对文件。'); assert.equal(updated.respondedAt, acceptedAt);
    updated = await fx.owner.respondWish(wish.id, { status: 'deferred', reply: '' });
    assert.equal(updated.status, 'deferred'); assert.equal(updated.ownerReply, null); assert.notEqual(updated.respondedAt, acceptedAt);
    updated = await fx.owner.respondWish(wish.id, { status: 'accepted' });
    assert.equal(updated.status, 'accepted'); assert.equal(updated.ownerReply, null);
    const herView = await fx.reader.wishes();
    assert.equal(herView[0].status, 'accepted');
    const historyLength = updated.history.length;
    assert.equal((await fx.owner.respondWish(wish.id, { status: 'accepted' })).history.length, historyLength, '重复点同一状态不灌历史');
  } finally { await fx.cleanup(); }
});

test('附本机 TXT：预览提交的字节校验后入架并锁定心愿，失败不入柜不丢卡；入架不改当前书不调模型', async () => {
  const existing = '她原本在读的书。\n这一段会变成当前书和书签，附心愿不能改它。\n';
  const fx = await fixture({ '原来在读.txt': existing });
  try {
    const firstRead = await fx.reader.readNext({ book: '原来在读' });
    const beforeShelf = await fx.owner.shelf();
    const wish = await fx.reader.writeWish({ ...baseInput, title: '我盼着的那本', reason: '想读它的续篇。' });
    await fx.owner.respondWish(wish.id, { status: 'accepted', reply: '我找找。' });
    await assert.rejects(fx.owner.attachLocalToWish(wish.id, { filename: '../想穿越.txt', bytes: Buffer.from('坏名字') }), ValidationError);
    await assert.rejects(fx.owner.attachLocalToWish(wish.id, { filename: '坏编码.txt', bytes: Buffer.from([0xff, 0xfe, 0x00]) }), ImportError);
    assert.equal((await fx.reader.listBooks()).length, 1);
    let listed = (await fx.owner.listWishes())[0]; assert.equal(listed.status, 'accepted'); assert.equal(listed.attached, null);
    const input = Buffer.from('给她找来的正文。\r\n这是第二行，也是她将会读到的一段。\r\n', 'utf8');
    const result = await fx.owner.attachLocalToWish(wish.id, { filename: '找到的版本.txt', bytes: input });
    assert.equal(result.wish.status, 'fulfilled'); assert.equal(result.wish.attached.kind, 'local-txt'); assert.equal(result.wish.attached.state, 'installed');
    assert.equal(result.wish.attached.bookId, result.book.id); assert.equal(result.wish.attached.bookTitle, '找到的版本'); assert.equal(result.wish.attached.fileName, '找到的版本.txt');
    assert.equal(result.wish.attached.bytes, (await readFile(path.join(fx.libraryDir, '找到的版本.txt'))).length); assert.ok(result.wish.closedAt);
    const afterShelf = await fx.owner.shelf();
    assert.equal(afterShelf.books.find(b => b.id === result.book.id).status, 'unread'); assert.equal(afterShelf.books.find(b => b.id === result.book.id).progress.charsRead, 0);
    assert.equal(afterShelf.currentBookId, beforeShelf.currentBookId); assert.equal(afterShelf.books.find(b => b.id === firstRead.book.id).progress.charsRead, firstRead.progress.charsRead);
    assert.equal(afterShelf.books.length, 2);
    assert.equal(existsSync(path.join(fx.libraryDir, '找到的版本.txt')), true);
    listed = (await fx.reader.wishes())[0]; assert.equal(listed.status, 'fulfilled'); assert.equal(listed.bookAvailable, true); assert.equal(listed.ownerReply, '我找找。');
    await assert.rejects(fx.reader.editWish(wish.id, { title: '改成别的' }), error => error instanceof WishError && /已经实现并锁定/.test(error.message));
    await assert.rejects(fx.reader.withdrawWish(wish.id), error => error instanceof WishError && /已经实现/.test(error.message));
    await assert.rejects(fx.owner.respondWish(wish.id, { status: 'deferred' }), error => error instanceof WishError && /不能再改回/.test(error.message));
    const replied = await fx.owner.respondWish(wish.id, { reply: '找到了，就是这一版，慢慢读。' });
    assert.equal(replied.status, 'fulfilled'); assert.equal(replied.ownerReply, '找到了，就是这一版，慢慢读。'); assert.ok(replied.repliedAt);
    const fileBefore = await readFile(path.join(fx.libraryDir, '找到的版本.txt'));
    await assert.rejects(fx.owner.attachLocalToWish(wish.id, { filename: '第二份.txt', bytes: Buffer.from('不许偷偷换书。') }), error => error instanceof WishError && /已经实现/.test(error.message));
    assert.equal(existsSync(path.join(fx.libraryDir, '第二份.txt')), false); assert.deepEqual(await readFile(path.join(fx.libraryDir, '找到的版本.txt')), fileBefore);
    await fx.owner.trashBook(result.book.id, { confirm: true });
    listed = (await fx.reader.wishes())[0]; assert.equal(listed.status, 'fulfilled'); assert.equal(listed.bookAvailable, false);
    assert.equal((await fx.app.budget.snapshot()).calls ?? 0, 0);
  } finally { await fx.cleanup(); }
});

test('附 GitHub 公开 TXT：网络失败不改心愿状态、无半成品；重试成功才入架实现；不碰她的当前书和书签', async () => {
  let mode = 'fail'; const calls = [];
  const fakeFetch = async (target, options) => {
    calls.push({ target, method: options.method });
    if (mode === 'fail') return new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain' } });
    return new Response('\uFEFF公开版本的正文。\r\n第二行。\r\n', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  };
  const fx = await fixture({}, { fetchImpl: fakeFetch });
  try {
    const wish = await fx.reader.writeWish({ title: '只收公开合法版本', url: 'https://example.com/library/77', reason: '来源只是线索，不是GitHub链接。' });
    await fx.owner.respondWish(wish.id, { status: 'accepted', reply: '我去找公开TXT。' });
    await assert.rejects(fx.owner.attachGithubToWish(wish.id, 'https://example.com/library/77.txt'), error => error?.code === 'SOURCE_UNSUPPORTED' || error?.name === 'UnsupportedSourceError');
    assert.equal(calls.length, 0, '不是允许的 GitHub TXT 链接不联网');
    await assert.rejects(fx.owner.attachGithubToWish(wish.id, 'https://github.com/alice/stories/blob/main/letters.txt'), error => error instanceof ImportError && /HTTP 502/.test(error.message));
    assert.equal(calls.length, 1); assert.equal(calls[0].method, 'GET');
    let card = (await fx.owner.listWishes())[0];
    assert.equal(card.status, 'accepted'); assert.equal(card.attached, null); assert.equal(card.delivery.state, 'failed'); assert.match(card.delivery.error, /HTTP 502/); assert.equal(card.ownerReply, '我去找公开TXT。');
    assert.equal((await fx.reader.listBooks()).length, 0);
    mode = 'ok';
    const result = await fx.owner.attachGithubToWish(wish.id, 'https://github.com/alice/stories/blob/main/letters.txt');
    assert.equal(calls.length, 2); assert.match(calls[1].target, /^https:\/\/raw\.githubusercontent\.com\/alice\/stories\/main\/letters\.txt$/);
    assert.equal(result.status, 'fulfilled'); assert.equal(result.attached.kind, 'github-txt'); assert.equal(result.attached.bytes, (await readFile(path.join(fx.libraryDir, 'letters.txt'))).length); assert.ok(result.attached.chars > 0);
    assert.equal(result.attached.title ?? result.attached.bookTitle, 'letters'); assert.equal(result.attached.rawUrl, 'https://raw.githubusercontent.com/alice/stories/main/letters.txt'); assert.equal(result.attached.sourceUrl, 'https://github.com/alice/stories/blob/main/letters.txt');
    const books = await fx.reader.listBooks(); assert.equal(books.length, 1); assert.equal(books[0].title, 'letters');
    const shelfBook = (await fx.owner.shelf()).books.find(b => b.id === books[0].id); assert.equal(shelfBook.status, 'unread'); assert.equal(shelfBook.progress.charsRead, 0);
    card = (await fx.reader.wishes())[0]; assert.equal(card.bookAvailable, true); assert.equal(card.attached.bookId, books[0].id);
    assert.equal(existsSync(path.join(fx.libraryDir, 'letters.txt')), true);
    assert.equal((await fx.app.budget.snapshot()).calls ?? 0, 0);
    const state = await fx.state(); assert.equal(state.currentBookId, null); assert.equal(state.lastRead, null);
  } finally { await fx.cleanup(); }
});

test('GitHub 附版本途中她撤回：下载迟到被丢弃不入柜；下载中不许改字、不许重复点，撤回可立即生效', async () => {
  let enteredResolve; let fetchCount = 0; let release;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  const fakeFetch = async () => {
    fetchCount++; enteredResolve();
    return await new Promise((resolve, reject) => { release = resolve; });
  };
  const fx = await fixture({}, { fetchImpl: fakeFetch });
  try {
    const wish = await fx.reader.writeWish(baseInput);
    await fx.owner.respondWish(wish.id, { status: 'accepted' });
    const pending = fx.owner.attachGithubToWish(wish.id, 'https://github.com/alice/stories/blob/main/new.txt');
    await entered;
    await assert.rejects(fx.reader.editWish(wish.id, { title: '下载中想改字' }), error => error instanceof WishError && /正在.*附版本/.test(error.message));
    await assert.rejects(fx.owner.attachGithubToWish(wish.id, 'https://github.com/alice/stories/blob/main/new.txt'), error => error instanceof WishError && /已经在下载/.test(error.message));
    assert.equal(fetchCount, 1);
    const withdrawn = await fx.reader.withdrawWish(wish.id);
    assert.equal(withdrawn.status, 'withdrawn'); assert.equal(withdrawn.delivery.state, 'cancelled');
    release(new Response('迟到的正文，没有资格入柜。\n', { status: 200, headers: { 'content-type': 'text/plain' } }));
    await assert.rejects(pending, error => error instanceof WishError && /状态已经变了/.test(error.message));
    const card = (await fx.owner.listWishes())[0];
    assert.equal(card.status, 'withdrawn'); assert.equal(card.attached, null); assert.equal(card.delivery.state, 'cancelled');
    assert.equal((await fx.reader.listBooks()).length, 0); assert.deepEqual((await readdir(fx.libraryDir)), []);
    assert.equal((await fx.state()).currentBookId, null);
  } finally { await fx.cleanup(); }
});

test('附版本途中进程中断：重开把下载标的可重试失败，不冒充已实现，留言和心愿都在且没有半成品书', async () => {
  const fx = await fixture();
  let reopened;
  try {
    const wish = await fx.reader.writeWish(baseInput);
    await fx.owner.respondWish(wish.id, { status: 'accepted', reply: '我正下载公开版本。' });
    await fx.app.close();
    const saved = await fx.state();
    saved.wishes[0].delivery = { kind: 'github-txt', state: 'downloading', attemptId: 'wish-github-interrupted-attempt', startedAt: '2026-12-20T19:00:09.000Z', fileName: 'unfinished.txt', url: 'https://github.com/alice/stories/blob/main/unfinished.txt', rawUrl: 'https://raw.githubusercontent.com/alice/stories/main/unfinished.txt', wishRevision: 1 };
    await writeFile(path.join(fx.dataDir, 'bookcase-state.json'), JSON.stringify(saved, null, 2) + '\n', 'utf8');
    reopened = await openBookcase({ libraryDir: fx.libraryDir, dataDir: fx.dataDir, logger: { warn() {} } });
    const card = (await reopened.owner.listWishes())[0];
    assert.equal(card.status, 'accepted'); assert.equal(card.ownerReply, '我正下载公开版本。'); assert.equal(card.attached, null);
    assert.equal(card.delivery.state, 'failed'); assert.match(card.delivery.error, /附版本时进程中断了，没有加入书柜；心愿还在，可以重试/);
    assert.equal(card.history.at(-1).action, 'wish_download_interrupted'); assert.equal(card.history.at(-1).attemptId, 'wish-github-interrupted-attempt');
    assert.equal((await reopened.reader.listBooks()).length, 0); assert.deepEqual(await readdir(fx.libraryDir), []);
    assert.equal((await reopened.owner.shelf()).books.length, 0);
  } finally { await reopened?.close().catch(() => {}); if (reopened) await fx.app.close().catch(() => {}); await rm(fx.root, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 }); }
});

test('她的书柜工具：亲手写卡、查看回应和附书、改字后请主人重看、撤回；没有回应或附书动作', async () => {
  const { createReaderToolSpec } = await import('../lib/index.js');
  const fx = await fixture();
  try {
    const tool = createReaderToolSpec(fx.app);
    for (const word of ['action=wish', 'action=wishes', 'action=wish_edit', 'action=wish_withdraw']) assert.ok(tool.description.includes(word), word);
    assert.match(tool.description, /普通网页只能留心愿，不会自动变成可读全文/);
    let text = await tool.execute({ action: 'wish', title: '想看的一本', url: 'https://example.com/a', reason: '书里有一句我想亲眼读到。' });
    assert.match(text, /记下了你的心愿 \[wish-/); assert.match(text, /现在只是留了一张卡，不代表能读到/);
    assert.equal(tool.output.render({}, text)[0].text, text);
    let card = (await fx.owner.listWishes())[0];
    text = await tool.execute({ action: 'wishes' });
    assert.match(text, /《想看的一本》｜等主人看看/); assert.match(text, /你写下的想读理由：书里有一句我想亲眼读到。/);
    await fx.owner.respondWish(card.id, { status: 'accepted', reply: '收下了，我慢慢找。' });
    text = await tool.execute({ action: 'wishes' });
    assert.match(text, /主人先收下了，还记着这件事/); assert.match(text, /主人的回复：收下了，我慢慢找。/);
    text = await tool.execute({ action: 'wish_edit', id: card.id, title: '想看的一本·修订', url: 'https://example.com/b', reason: '换成另一个版本，我还是想读。' });
    assert.match(text, /已改好你的心愿.*修订/); assert.match(text, /主人会重新看这张新内容/);
    text = await tool.execute({ action: 'wish_edit', id: card.id, title: '' });
    assert.match(text, /书柜这次没办成：心愿要写书名/);
    await fx.owner.attachLocalToWish(card.id, { filename: '终于读到.txt', bytes: Buffer.from('真正的可读正文。\n') });
    await fx.owner.respondWish(card.id, { reply: '这回真的找到了。' });
    text = await tool.execute({ action: 'wishes' });
    assert.match(text, /已实现，书已经加入书架/); assert.match(text, /附上的可读版本：《终于读到》｜已经在你的书柜里/); assert.match(text, /主人的回复：这回真的找到了。/);
    text = await tool.execute({ action: 'wish_edit', id: card.id, reason: '我要改掉已实现的理由。' });
    assert.match(text, /书柜这次没办成：.*已经实现并锁定/);
    text = await tool.execute({ action: 'wish_withdraw', id: card.id });
    assert.match(text, /书柜这次没办成：.*已经实现/);
    assert.equal((await fx.owner.listWishes())[0].status, 'fulfilled');
    const second = await fx.reader.writeWish({ title: '第一张灰卡', url: 'https://example.com/c', reason: '后来不想读了。' });
    text = await tool.execute({ action: 'wish_withdraw', id: second.id });
    assert.match(text, /已撤回你的心愿/); assert.match(text, /灰卡只读/);
    text = await tool.execute({ action: 'wishes' });
    assert.match(text, /你已经撤回，灰卡只读/); assert.match(text, /又想要的话可以重新写一张新卡/);
    text = await tool.execute({ action: 'respond', id: second.id, status: 'accepted' });
    assert.match(text, /没有“respond”这个动作/);
    assert.equal((await fx.owner.listWishes()).find(item => item.id === second.id).status, 'withdrawn');
  } finally { await fx.cleanup(); }
});

test('主人 HTTP：GET 心愿、回应、原始字节附本机 TXT、清空撤愿；她的工具和坏输入没有主人权限', async () => {
  const fx = await fixture();
  const api = await startOwnerApi(fx.app);
  const base = `${api.url}/api/bookcase`;
  const post = async (leaf, body, headers = { 'Content-Type': 'application/json' }) => {
    const r = await fetch(`${base}/${leaf}`, { method: 'POST', headers, body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  try {
    let r = await fetch(`${base}/wishes`); let body = await r.json();
    assert.equal(r.status, 200); assert.deepEqual(body.data, []);
    let wish = await fx.reader.writeWish(baseInput);
    let result = await post(`wishes/${encodeURIComponent(wish.id)}/respond`, { status: 'nonsense', reply: 'x' }); assert.equal(result.status, 400);
    result = await post(`wishes/${encodeURIComponent(wish.id)}/respond`, { status: 'accepted', reply: '收到，我记着了。' }); assert.equal(result.status, 200); assert.equal(result.body.data.status, 'accepted'); assert.equal(result.body.data.ownerReply, '收到，我记着了。');
    r = await fetch(`${base}/wishes`); body = await r.json(); assert.equal(body.data[0].ownerReply, '收到，我记着了。'); assert.equal(body.data[0].reason, baseInput.reason);
    result = await post(`wishes/${encodeURIComponent(wish.id)}/attach-local?filename=${encodeURIComponent('真到了.txt')}`, Buffer.from('这是给她的可读正文。\n', 'utf8'), { 'Content-Type': 'application/octet-stream' });
    assert.equal(result.status, 200); assert.equal(result.body.data.wish.status, 'fulfilled'); assert.equal(result.body.data.book.title, '真到了');
    result = await post(`wishes/${encodeURIComponent(wish.id)}/attach-local?filename=again.txt`, Buffer.from('第二本'), { 'Content-Type': 'application/octet-stream' }); assert.equal(result.status, 409);
    result = await post(`wishes/${encodeURIComponent(wish.id)}/respond`, { reply: '找到了，读读看。' }); assert.equal(result.status, 200); assert.equal(result.body.data.status, 'fulfilled'); assert.equal(result.body.data.ownerReply, '找到了，读读看。');
    result = await post(`wishes/${encodeURIComponent(wish.id)}/respond`, { status: 'deferred' }); assert.equal(result.status, 409);
    result = await post('wishes/clear-withdrawn', { confirm: false }); assert.equal(result.status, 400);
    const second = await fx.reader.writeWish({ title: '撤回的卡', url: 'https://example.com/withdraw', reason: '试一下撤回的记录。' });
    await fx.reader.withdrawWish(second.id);
    result = await post('wishes/clear-withdrawn', { confirm: true }); assert.equal(result.status, 200); assert.deepEqual(result.body.data, { removed: 1 });
    const third = await fx.reader.writeWish({ title: '再用 GitHub 附', url: 'https://example.com/gh', reason: '找到公开 TXT 才附。' });
    result = await post(`wishes/${encodeURIComponent(third.id)}/attach-github`, { url: 'https://example.com/not-github.txt' }); assert.equal(result.status, 422);
    result = await post(`wishes/${encodeURIComponent(third.id)}/attach-github`, { url: '' }); assert.equal(result.status, 400);
    result = await post(`wishes/${encodeURIComponent('wish-00000000-0000-4000-8000-999999999999')}/respond`, { reply: 'x' }); assert.equal(result.status, 404);
    assert.equal((await fx.reader.listBooks()).length, 1, '失败不增加书');
    assert.equal((await fx.reader.listBooks()).length, 1, '她只有读书、看心愿、写改撤的工具，没有回复或附版本能力');
  } finally { await api.close(); await fx.cleanup(); }
});
