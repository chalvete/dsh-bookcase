import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openBookcase, startOwnerApi, ReadingMemoryStore, freshState,
  ValidationError, TrashError, BookNotFoundError, NoCurrentBookError, NoLastReadingError,
} from '../lib/index.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const fileSha = async file => sha(await readFile(file));
const code = error => error?.code;
const targetText = '第一段：阿遥在旧书店看见一盏自己亮起来的台灯。\n第二段：店主说这盏灯只借给想知道下一句的人。\n第三段：她抱着蓝封皮的书，听见窗外最后一班电车进站。\n';
const otherText = '另一本：这是她本来就在读的书，不能因为删掉别的书就丢了它的书签。\n这一行足够让她继续读下去。\n';

function answer(input, number) {
  const quote = input.passage.split('\n').map(line => line.trim()).find(Boolean);
  return {
    update: { event: `她读了《${input.title}》的第${number}段。`, evidence: [quote], thread: `《${input.title}》的线索还在继续。`, open: ['下一段会发生什么？'], people: [] },
    meta: { provider: 'fake', model: 'fake-ledger', inputTokens: 50, outputTokens: 20 },
  };
}

async function fixture(files = { '要删的书.txt': targetText, '留下的书.txt': otherText }, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-trash-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(libraryDir, name), content, 'utf8');
  let serial = 0;
  let clock = Date.parse('2026-12-20T10:00:00.000Z');
  const app = await openBookcase({ libraryDir, dataDir, now: () => new Date(clock += 1000), makeId: () => `trash-test-${++serial}`, logger: { warn() {} }, ...options });
  const file = name => path.join(dataDir, name);
  return {
    root, libraryDir, dataDir, app, reader: app.reader, owner: app.owner, trashRoot: path.join(dataDir, 'bookcase-trash'),
    state: async () => { try { return JSON.parse(await readFile(file('bookcase-state.json'), 'utf8')); } catch (error) { if (error?.code === 'ENOENT') return freshState(); throw error; } },
    memory: async () => JSON.parse(await readFile(file('bookcase-reading-memory.json'), 'utf8')),
    cleanup: async () => { await app.close().catch(() => {}); await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 }); },
  };
}

test('主人专用：读书工具看不到回收站操作；未经确认或不存在/重复删除都不碰书和记忆', async () => {
  const fx = await fixture();
  try {
    for (const name of ['listTrash', 'trashBook', 'restoreTrash', 'purgeTrash', 'emptyTrash']) assert.equal(name in fx.reader, false, name);
    assert.equal(typeof fx.owner.trashBook, 'function');
    const book = (await fx.reader.listBooks()).find(item => item.title === '要删的书');
    const before = await fx.state();
    for (const wrong of [undefined, null, {}, { confirm: false }, { confirm: 'true' }]) {
      await assert.rejects(fx.owner.trashBook(book.id, wrong), error => error instanceof ValidationError && /再确认/.test(error.message));
    }
    assert.deepEqual(await fx.state(), before);
    assert.equal(await fileSha(path.join(fx.libraryDir, book.source.locator.relativePath)), sha(Buffer.from(targetText)));
    await assert.rejects(fx.owner.trashBook('local-txt:missing', { confirm: true }), BookNotFoundError);
    await assert.rejects(fx.owner.restoreTrash('trash-00000000-0000-0000-0000-000000000000'), error => error instanceof TrashError && code(error) === 'TRASH_CONFLICT');
    await assert.rejects(fx.owner.purgeTrash('trash-00000000-0000-0000-0000-000000000000', { confirm: true }), TrashError);
    for (const wrong of [{}, { confirm: false }]) await assert.rejects(fx.owner.emptyTrash(wrong), /再确认/);
  } finally { await fx.cleanup(); }
});

test('删除当前在读的书：TXT 副本、书签、上一段、伴读账和待办一起离开活动区；恢复后原样回来', async () => {
  const calls = [];
  const analyst = { provider: 'fake', model: 'fake-ledger', async analyze(input) { calls.push(input); return answer(input, calls.length); } };
  const fx = await fixture(undefined, { analyst });
  try {
    const first = await fx.reader.readNext({ book: '要删的书' });
    await fx.app.continuity.waitForIdle();
    const id = first.book.id;
    const rawState = await fx.state();
    const rawMemory = await fx.memory();
    const rawBudget = await readFile(path.join(fx.dataDir, 'bookcase-budget.json'));
    assert.equal(rawState.currentBookId, id);
    assert.equal(rawMemory.books[id].notes.length, 1);
    assert.equal(rawMemory.books[id].pending.length, 0);
    const rawBook = await readFile(path.join(fx.libraryDir, '要删的书.txt'));
    const rawBookSha = sha(rawBook);
    const originalProgress = structuredClone(rawState.books[id]);
    const originalLastRead = structuredClone(rawState.lastRead);
    const originalStatus = (await fx.owner.shelf()).books.find(book => book.id === id).status;

    const result = await fx.owner.trashBook(id, { confirm: true });
    assert.equal(result.clearedCurrent, true);
    assert.equal(result.currentBookId, null);
    assert.equal(result.record.title, '要删的书');
    assert.equal(result.record.bookmark.charsRead, first.progress.charsRead);
    assert.equal(result.record.memory.hadLedger, true);
    assert.equal(result.record.memory.notes, 1);
    assert.equal(result.record.memory.pending, 0);
    assert.equal(Object.hasOwn(result.record, 'memoryEntry'), false, '公开回收站列表不吐内部账本');
    assert.equal(existsSync(path.join(fx.libraryDir, '要删的书.txt')), false);
    assert.equal(existsSync(path.join(fx.libraryDir, '留下的书.txt')), true);
    const [trashDirEntry] = await readdir(fx.trashRoot);
    assert.match(trashDirEntry, /^trash-[0-9a-f-]{36}$/);
    assert.equal(await fileSha(path.join(fx.trashRoot, trashDirEntry, 'book.txt')), rawBookSha, '原 TXT 字节完整搬走');
    let disk = await fx.state();
    assert.equal(disk.currentBookId, null);
    assert.equal(disk.lastRead, null);
    assert.equal(Object.hasOwn(disk.books, id), false);
    assert.equal(disk.trash.length, 1);
    assert.deepEqual(disk.trash[0].progress, originalProgress);
    assert.deepEqual(disk.trash[0].lastRead, originalLastRead);
    assert.deepEqual(disk.trash[0].memory, rawMemory.books[id]);
    const afterMemory = await fx.memory();
    assert.equal(Object.hasOwn(afterMemory.books, id), false);
    assert.equal(await fileSha(path.join(fx.dataDir, 'bookcase-budget.json')), sha(rawBudget), '删除不退已有费用、也不产生新账');
    assert.equal(calls.length, 1);
    assert.deepEqual((await fx.owner.listTrash()).items.map(item => item.id), [result.record.id]);
    assert.deepEqual((await fx.owner.shelf()).books.map(book => book.title), ['留下的书']);
    await assert.rejects(fx.reader.readNext(), NoCurrentBookError);
    await assert.rejects(fx.reader.rereadLast(), NoLastReadingError);
    await assert.rejects(fx.owner.trashBook(id, { confirm: true }), error => error instanceof TrashError && /已经在回收站/.test(error.message));

    const restored = await fx.owner.restoreTrash(result.record.id);
    assert.deepEqual({ ...restored, title: undefined }, { restored: true, bookId: id, title: undefined, bookmarkRestored: true, memoryRestored: true, currentBookId: id });
    assert.equal(await fileSha(path.join(fx.libraryDir, '要删的书.txt')), rawBookSha);
    disk = await fx.state();
    assert.deepEqual(disk.books[id], originalProgress);
    assert.deepEqual(disk.lastRead, originalLastRead);
    assert.equal(disk.currentBookId, id);
    assert.deepEqual(disk.trash, []);
    assert.deepEqual(await fx.memory(), rawMemory);
    assert.equal(existsSync(path.join(fx.trashRoot, trashDirEntry)), false, '恢复后不留下空条目');
    assert.deepEqual((await fx.owner.listTrash()).items, []);
    assert.equal((await fx.owner.shelf()).books.find(book => book.id === id).status, originalStatus);
    assert.equal((await fx.reader.rereadLast()).text, first.text);
    assert.equal(await fileSha(path.join(fx.dataDir, 'bookcase-budget.json')), sha(rawBudget));
    assert.equal(calls.length, 1, '移进回收站和恢复都不调用模型');
  } finally { await fx.cleanup(); }
});

test('删不在读的书不动她的当前书和另一本记忆；期间读了别的书，恢复也不抢当前书签', async () => {
  const analyst = { provider: 'fake', model: 'fake-ledger', async analyze(input) { return answer(input, 1); } };
  const fx = await fixture(undefined, { analyst });
  try {
    const a = await fx.reader.readNext({ book: '要删的书' });
    await fx.app.continuity.waitForIdle();
    const b = await fx.reader.readNext({ book: '留下的书' });
    await fx.app.continuity.waitForIdle();
    const before = await fx.state();
    const beforeMemory = await fx.memory();
    const gone = await fx.owner.trashBook(a.book.id, { confirm: true });
    assert.equal(gone.clearedCurrent, false);
    let disk = await fx.state();
    assert.equal(disk.currentBookId, b.book.id);
    assert.deepEqual(disk.lastRead, before.lastRead);
    assert.deepEqual(disk.books[b.book.id], before.books[b.book.id]);
    assert.deepEqual((await fx.memory()).books[b.book.id], beforeMemory.books[b.book.id]);
    assert.equal(Object.hasOwn((await fx.memory()).books, a.book.id), false);
    assert.equal((await fx.owner.shelf()).books.length, 1);
    assert.equal((await fx.reader.readNext()).book.id, b.book.id, '她还能接着读留下的那本');

    const restored = await fx.owner.restoreTrash(gone.record.id);
    assert.equal(restored.currentBookId, b.book.id);
    disk = await fx.state();
    assert.equal(disk.currentBookId, b.book.id);
    assert.notEqual(disk.lastRead.bookId, a.book.id, '不会拿旧上一段覆盖后来读的那本');
    assert.deepEqual(disk.books[a.book.id], before.books[a.book.id], '这本书自己的书签仍找回');
    assert.deepEqual((await fx.memory()).books[a.book.id], beforeMemory.books[a.book.id]);
    assert.equal((await fx.owner.shelf()).books.length, 2);
  } finally { await fx.cleanup(); }
});

test('回收站持有未整理的伴读待办：活动队列不再处理，恢复后待办也回来，不偷偷花云端钱', async () => {
  const text = targetText;
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-trash-memory-'));
  const libraryDir = path.join(root, 'library'); const dataDir = path.join(root, 'data'); await mkdir(libraryDir, { recursive: true });
  await writeFile(path.join(libraryDir, '待办.txt'), text, 'utf8');
  let app = await openBookcase({ libraryDir, dataDir, logger: { warn() {} } });
  const id = (await app.reader.listBooks())[0].id;
  const version = sha(text);
  const start = 0; const end = text.indexOf('\n'); const excerptHash = sha(text.slice(start, end));
  const pendingEntry = { version, ledger: null, notes: [], pending: [{ id: 'ledger-pending-1', bookId: id, startOffset: start, endOffset: end, version, excerptHash, at: '2026-12-20T09:00:00.000Z', attempts: 1, lastError: '上次断网' }] };
  await new ReadingMemoryStore(dataDir).save({ schemaVersion: 1, books: { [id]: pendingEntry } });
  await app.close();
  const calls = [];
  app = await openBookcase({ libraryDir, dataDir, analyst: { provider: 'fake', model: 'fake-ledger', async analyze(input) { calls.push(input); return answer(input, 1); } }, logger: { warn() {} } });
  try {
    const result = await app.owner.trashBook(id, { confirm: true });
    assert.equal(result.record.memory.pending, 1);
    assert.deepEqual((await app.continuity.snapshot()).books, {}, '活动队列里没有它，不会对已删除原文发起整理');
    assert.deepEqual(await app.owner.listTrash().then(r => r.items[0].memory), { hadLedger: false, notes: 0, pending: 1 });
    assert.equal(calls.length, 0);
    await app.owner.restoreTrash(result.record.id);
    assert.deepEqual((await app.continuity.snapshot()).books[id], pendingEntry);
    assert.equal(calls.length, 0, '恢复也不自动触发花钱；等她真正再读时才由原队列规则处理');
  } finally { await app.close(); await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 30 }); }
});

test('删除等正在整理的那笔结清再搬走记忆，结果只进回收站，不会复活成活动账', async () => {
  let release; let startedResolve;
  const started = new Promise(resolve => { startedResolve = resolve; });
  const analyst = { provider: 'fake', model: 'fake-ledger', calls: 0, analyze(input) { this.calls++; startedResolve(); return new Promise(resolve => { release = () => resolve(answer(input, 1)); }); } };
  const fx = await fixture(undefined, { analyst });
  try {
    const result = await fx.reader.readNext({ book: '要删的书' });
    await started;
    let deletedAt = null;
    const deleting = fx.owner.trashBook(result.book.id, { confirm: true }).then(value => { deletedAt = Date.now(); return value; });
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(deletedAt, null, '整理中的账还没落定，不半路撕掉');
    release();
    const moved = await deleting;
    assert.equal(moved.record.memory.hadLedger, true);
    assert.deepEqual((await fx.app.continuity.snapshot()).books, {});
    assert.equal((await fx.memory()).books[result.book.id], undefined);
    assert.equal(analyst.calls, 1);
    assert.equal((await fx.owner.budgetStatus()).today.calls, 1, '已发出的那笔由预算照常记账');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual((await fx.app.continuity.snapshot()).books, {}, '迟到的完成不会把账写回活动文件');
  } finally { await fx.cleanup(); }
});

test('永久删除只清书柜副本和账目，最初导入的源 TXT 不动，花过的钱仍留账；恢复遇到同名新书不会覆盖', async () => {
  const fx = await fixture({ '留下.txt': otherText });
  try {
    const sourcePath = path.join(fx.root, '我的原始稿.txt'); await writeFile(sourcePath, '原始稿：可以删掉书柜里的副本，但这一份要一直留着。\n', 'utf8');
    const rawSource = await fileSha(sourcePath);
    const imported = await fx.owner.importLocalTxt({ filename: '我的原始稿.txt', bytes: await readFile(sourcePath) });
    const trashed = await fx.owner.trashBook(imported.book.id, { confirm: true });
    await assert.rejects(fx.owner.purgeTrash(trashed.record.id, {}), /再确认/);
    assert.equal((await fx.owner.listTrash()).count, 1);
    const budgetBefore = await fx.owner.budgetStatus();
    const purged = await fx.owner.purgeTrash(trashed.record.id, { confirm: true });
    assert.deepEqual({ removed: purged.removed, title: purged.title }, { removed: 1, title: '我的原始稿' });
    assert.equal(existsSync(path.join(fx.libraryDir, '我的原始稿.txt')), false);
    assert.equal(existsSync(path.join(fx.trashRoot, trashed.record.id)), false);
    assert.equal((await fx.owner.listTrash()).count, 0);
    assert.equal(await fileSha(sourcePath), rawSource, '源文件根本不在书柜目录里，永久清空碰不到');
    assert.deepEqual(await fx.owner.budgetStatus(), budgetBefore);
    await assert.rejects(fx.owner.restoreTrash(trashed.record.id), /找不到/);
    assert.equal((await fx.owner.shelf()).books.some(book => book.title === '我的原始稿'), false);

    const second = await fx.owner.importLocalTxt({ filename: '我的原始稿.txt', bytes: Buffer.from('重新导入的新副本，内容不同。') });
    const secondId = second.book.id;
    assert.equal(secondId, imported.book.id, '同一路径的本地书编号稳定');
    assert.equal((await fx.owner.shelf()).books.find(book => book.id === secondId).status, 'unread', '删掉后的新副本不会诈尸带出旧书签');
    const old = await fx.owner.importLocalTxt({ filename: '另一稿.txt', bytes: Buffer.from('先放进回收站，再出现同名书。') });
    const oldMoved = await fx.owner.trashBook(old.book.id, { confirm: true });
    const blocker = await fx.owner.importLocalTxt({ filename: '另一稿.txt', bytes: Buffer.from('新来的，不能被旧稿恢复时盖掉。') });
    assert.equal(blocker.book.title, '另一稿');
    await assert.rejects(fx.owner.restoreTrash(oldMoved.record.id), error => error instanceof TrashError && code(error) === 'TRASH_CONFLICT' && /不会覆盖/.test(error.message));
    assert.equal(await readFile(path.join(fx.libraryDir, '另一稿.txt'), 'utf8'), '新来的，不能被旧稿恢复时盖掉。');
    assert.equal(existsSync(path.join(fx.trashRoot, oldMoved.record.id, 'book.txt')), true, '冲突时回收站副本原封不动');
    const finalList = await fx.owner.shelf();
    assert.equal(finalList.books.length, 3, '留下、重新导入原稿、另一稿新书都还在；被挡住的旧稿仍仅在回收站');
  } finally { await fx.cleanup(); }
});

test('清空回收站一次只清其中的多本，没确认一本也不动', async () => {
  const files = { '一.txt': '第一本可以删的样书。', '二.txt': '第二本可以删的样书。', '留.txt': otherText };
  const fx = await fixture(files);
  try {
    const shelf = await fx.owner.shelf();
    const one = shelf.books.find(book => book.title === '一'); const two = shelf.books.find(book => book.title === '二');
    const t1 = await fx.owner.trashBook(one.id, { confirm: true }); const t2 = await fx.owner.trashBook(two.id, { confirm: true });
    assert.equal((await fx.owner.shelf()).books.length, 1);
    assert.equal((await fx.owner.listTrash()).count, 2);
    let disk = await fx.state();
    assert.deepEqual(new Set(disk.trash.map(item => item.id)), new Set([t1.record.id, t2.record.id]));
    await assert.rejects(fx.owner.emptyTrash(null), ValidationError);
    assert.equal((await fx.owner.listTrash()).count, 2, '没确认就一本也不动');
    const result = await fx.owner.emptyTrash({ confirm: true });
    assert.equal(result.removed, 2);
    disk = await fx.state();
    assert.deepEqual(disk.trash, []);
    assert.deepEqual((await fx.owner.listTrash()).items, []);
    assert.deepEqual(await readdir(fx.trashRoot), []);
    assert.deepEqual((await fx.owner.shelf()).books.map(book => book.title), ['留']);
    assert.equal((await fx.owner.emptyTrash({ confirm: true })).removed, 0);
  } finally { await fx.cleanup(); }
});

test('回收站自己坏了或伴读文件读不了时宁可停下：不丢原 TXT、书签和已有记忆', async () => {
  const fx = await fixture({ '要删的书.txt': targetText });
  try {
    await fx.reader.readNext({ book: '要删的书' });
    const id = (await fx.owner.shelf()).books[0].id;
    const progressBefore = (await fx.state()).books[id];
    const textBefore = await fileSha(path.join(fx.libraryDir, '要删的书.txt'));
    await fx.app.close();
    // 没有云端队列打开时，删除直接保管阅读账文件；文件内容坏掉必须拒绝，而不是把它当空账丢掉。
    await writeFile(path.join(fx.dataDir, 'bookcase-reading-memory.json'), '{broken', 'utf8');
    const reopened = await openBookcase({ libraryDir: fx.libraryDir, dataDir: fx.dataDir, logger: { warn() {} } });
    try {
      await assert.rejects(reopened.owner.trashBook(id, { confirm: true }), error => error instanceof TrashError && code(error) === 'TRASH_FAILED');
      assert.equal(await fileSha(path.join(fx.libraryDir, '要删的书.txt')), textBefore);
      assert.deepEqual((await reopened.owner.shelf()).currentBookId, id);
      assert.deepEqual((await reopened.owner.listTrash()).items, []);
      const state = JSON.parse(await readFile(path.join(fx.dataDir, 'bookcase-state.json'), 'utf8'));
      assert.deepEqual(state.books[id], progressBefore);
      assert.equal(await readFile(path.join(fx.dataDir, 'bookcase-reading-memory.json'), 'utf8'), '{broken', '没把坏账覆盖成空文件');
    } finally { await reopened.close(); }
  } finally { await fx.cleanup(); }
});

test('主人 HTTP：GET 回收站、两次确认语义、恢复和永久清空；她的读书工具没有这些入口', async () => {
  const fx = await fixture();
  const api = await startOwnerApi(fx.app);
  const base = `${api.url}/api/bookcase`;
  const post = async (leaf, body) => {
    const r = await fetch(`${base}/${leaf}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  try {
    const book = (await fx.reader.listBooks()).find(item => item.title === '要删的书');
    let result = await post('books/trash', { bookId: book.id, confirm: false });
    assert.equal(result.status, 400);
    assert.equal(existsSync(path.join(fx.libraryDir, '要删的书.txt')), true);
    result = await post('books/trash', { bookId: book.id, confirm: true });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.record.title, '要删的书');
    const trashId = result.body.data.record.id;
    let response = await fetch(`${base}/trash`);
    let payload = await response.json();
    assert.equal(response.status, 200);
    assert.equal(payload.data.count, 1);
    assert.equal(payload.data.items[0].id, trashId);
    assert.deepEqual((await fx.owner.shelf()).books.map(item => item.title), ['留下的书']);

    result = await post(`trash/${encodeURIComponent(trashId)}/restore`, {});
    assert.equal(result.status, 200);
    assert.equal(result.body.data.bookmarkRestored, false);
    assert.equal(result.body.data.memoryRestored, false);
    assert.equal((await fx.owner.shelf()).books.length, 2);
    result = await post(`trash/${encodeURIComponent(trashId)}/restore`, {});
    assert.equal(result.status, 409);

    result = await post('books/trash', { bookId: book.id, confirm: true });
    const secondTrashId = result.body.data.record.id;
    result = await post(`trash/${encodeURIComponent(secondTrashId)}/purge`, { confirm: false });
    assert.equal(result.status, 400);
    assert.equal((await fx.owner.listTrash()).count, 1);
    result = await post(`trash/${encodeURIComponent(secondTrashId)}/purge`, { confirm: true });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.removed, 1);
    assert.equal((await fx.owner.listTrash()).count, 0);
    result = await post(`trash/${encodeURIComponent(secondTrashId)}/purge`, { confirm: true });
    assert.equal(result.status, 409);

    result = await post('trash/empty', { confirm: true });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.removed, 0);
  } finally { await api.close(); await fx.cleanup(); }
});
