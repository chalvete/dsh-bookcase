import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openBookcase, ownerBookmarkPage, sliceOwnerPage, startOwnerApi } from '../lib/index.js';

const HEAD = '开头：她把书翻到有阳光的一页。😀\n';
const BODY = '窗外的风轻轻掠过树梢，书页上的字慢慢往下走。\n';
const LONG = HEAD + BODY.repeat(80);
const code = error => error?.code;

async function fixture({ withAnalyst = false, text = LONG } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-reader-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  await writeFile(path.join(libraryDir, '主人翻书测试.txt'), text, 'utf8');
  let calls = 0;
  const analyst = withAnalyst ? {
    analyze: async () => {
      calls++;
      return { event: '开头：她把书翻到有阳光的一页。', evidence: ['开头：她把书翻到有阳光的一页。'], thread: '客观主线只在后台', open: [], people: [] };
    },
  } : null;
  let serial = 0;
  const app = await openBookcase({ libraryDir, dataDir, analyst, makeId: () => 'id-' + (++serial) });
  const book = (await app.owner.shelf()).books[0];
  return { root, libraryDir, dataDir, app, book, calls: () => calls, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('原文分页：按 Unicode 码点切，不吞字、不重叠，表情代理对不会被劈开', () => {
  const text = 'A😀中\n文书';
  const pages = [];
  for (let start = 0; start < [...text].length; start += 2) pages.push(sliceOwnerPage(text, start, 2));
  assert.equal(pages.map(page => page.text).join(''), text);
  assert.deepEqual(pages.map(page => [page.startOffset, page.endOffset]), [[0, 3], [3, 5], [5, 7]]);
  assert.ok(pages.every(page => !/[\uD800-\uDFFF]$/.test(page.text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))));
  assert.deepEqual([0, 1, 2, 3, 4].map(read => ownerBookmarkPage(read, 2)), [0, 0, 0, 1, 1]);
});

test('主人翻书：返回原文与唯一历史书签，翻遍全书也不改她的书签、不发起云端调用、不展示后台摘要', async () => {
  const fx = await fixture({ withAnalyst: true });
  try {
    const firstRead = await fx.app.reader.readNext({ book: fx.book.id });
    await fx.app.continuity.waitForIdle();
    assert.equal(fx.calls(), 1, '她真实读第一段时后台只整理一次');
    const readState = JSON.parse(await readFile(path.join(fx.dataDir, 'bookcase-state.json'), 'utf8'));
    const saved = readState.books[fx.book.id];
    assert.ok(saved.charsRead > 0 && saved.charsRead < [...LONG].length);
    const frozen = await readFile(path.join(fx.dataDir, 'bookcase-state.json'));

    const opened = await fx.app.owner.readBook(fx.book.id);
    assert.equal(opened.book.id, fx.book.id);
    assert.match(opened.book.title, /主人翻书测试/);
    assert.deepEqual(Object.keys(opened).sort(), ['book', 'bookmark', 'page', 'text', 'version']);
    assert.equal(opened.version, readState.lastRead.version, '原文页带只读版本标识，供主人界面核对她的批注属于同一版原文');
    assert.equal(opened.page.charsPerPage, 640);
    assert.equal(opened.page.index, opened.bookmark.pageIndex);
    assert.equal(opened.bookmark.status, 'reading');
    assert.equal(opened.bookmark.offset, saved.offset);
    assert.equal(opened.bookmark.charsRead, saved.charsRead);
    assert.equal(opened.bookmark.totalChars, [...LONG].length);
    assert.ok(opened.page.startOffset < opened.bookmark.offset && opened.bookmark.offset <= opened.page.endOffset, '她最后读到的那一页应包含停点');
    assert.equal(JSON.stringify(opened).includes('客观主线只在后台'), false, '自动摘要不进入主人原文回应');
    assert.equal(Object.hasOwn(opened, 'notes'), false);
    assert.equal(Object.hasOwn(opened, 'annotations'), false);

    const pieces = [];
    const perPage = 80;
    let totalPages;
    for (let index = 0; ; index++) {
      const page = await fx.app.owner.readBook(fx.book.id, { page: index, charsPerPage: perPage });
      totalPages = page.page.totalPages;
      assert.equal(page.page.index, index);
      assert.equal(page.bookmark.offset, saved.offset);
      assert.equal(page.bookmark.charsRead, saved.charsRead);
      assert.equal(Object.hasOwn(page, 'notes'), false);
      pieces.push(page.text);
      if (index + 1 === totalPages) break;
    }
    assert.equal(totalPages, Math.ceil([...LONG].length / perPage));
    assert.equal(pieces.join(''), LONG);
    assert.equal(fx.calls(), 1, '主人翻遍所有页没有新增任何一次云端整理');
    assert.deepEqual(await readFile(path.join(fx.dataDir, 'bookcase-state.json')), frozen, '状态文件逐字节未变');
    const shelf = await fx.app.owner.shelf();
    assert.equal(shelf.currentBookId, fx.book.id);
    assert.equal(shelf.books[0].progress.charsRead, saved.charsRead);
    assert.equal(shelf.enabled, true);
    await assert.rejects(() => fx.app.owner.readBook(fx.book.id, { page: totalPages }), /超出原书范围/);
    await assert.rejects(() => fx.app.owner.readBook(fx.book.id, { page: -1 }), /页码/);
    await assert.rejects(() => fx.app.owner.readBook(fx.book.id, { page: 1.5 }), /页码/);
    await assert.rejects(() => fx.app.owner.readBook(fx.book.id, { charsPerPage: 99999 }), /每页字数/);
    await assert.rejects(() => fx.app.owner.readBook('missing-book'), error => code(error) === 'BOOK_NOT_FOUND');
  } finally { await fx.app.close(); await fx.cleanup(); }
});

test('读完的短书：打开就落在最后一页，唯一书签标成全书结尾；未读时没有书签', async () => {
  const fx = await fixture({ text: '短短的原文。\n' });
  try {
    const unread = await fx.app.owner.readBook(fx.book.id);
    assert.equal(unread.bookmark, null);
    assert.equal(unread.page.index, 0);
    assert.equal(unread.page.totalPages, 1);
    assert.equal(unread.text, '短短的原文。\n');
    await fx.app.reader.readNext({ book: fx.book.id });
    const finished = await fx.app.owner.readBook(fx.book.id);
    assert.equal(finished.bookmark.status, 'finished');
    assert.equal(finished.bookmark.offset, finished.text.length);
    assert.equal(finished.bookmark.charsRead, [...finished.text].length);
    assert.equal(finished.page.index, finished.page.totalPages - 1);
    assert.equal(finished.page.startOffset < finished.bookmark.offset && finished.bookmark.offset <= finished.page.endOffset, true);
  } finally { await fx.app.close(); await fx.cleanup(); }
});

test('原书内容变过：可照常读新原文，但旧书签不硬套到新原文上，也不改旧进度', async () => {
  const fx = await fixture({ text: '旧的第一段内容。\n' });
  try {
    await fx.app.reader.readNext({ book: fx.book.id });
    const before = await readFile(path.join(fx.dataDir, 'bookcase-state.json'));
    await writeFile(path.join(fx.libraryDir, '主人翻书测试.txt'), '新版的原文完全不一样，还更长一些。\n', 'utf8');
    const view = await fx.app.owner.readBook(fx.book.id);
    assert.equal(view.bookmark.status, 'changed');
    assert.equal(view.bookmark.offset, null);
    assert.equal(view.bookmark.pageIndex, null);
    assert.equal(view.page.index, 0);
    assert.match(view.text, /^新版的原文/);
    assert.deepEqual(await readFile(path.join(fx.dataDir, 'bookcase-state.json')), before);
    assert.equal((await fx.app.owner.shelf()).books[0].status, 'changed');
  } finally { await fx.app.close(); await fx.cleanup(); }
});

test('原文只读接口：本机可翻页，坏页码和未知书被拒，POST 不开放，无云端账字段', async () => {
  const fx = await fixture({ withAnalyst: true });
  const api = await startOwnerApi(fx.app);
  try {
    await fx.app.reader.readNext({ book: fx.book.id });
    await fx.app.continuity.waitForIdle();
    const base = `${api.url}/api/bookcase`;
    const get = async (leaf, options) => { const response = await fetch(`${base}/${leaf}`, options); return { status: response.status, json: await response.json() }; };
    let r = await get('reading/' + encodeURIComponent(fx.book.id));
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.data.page.charsPerPage, 640);
    assert.equal(r.json.data.bookmark.status, 'reading');
    assert.equal(r.json.data.page.index, r.json.data.bookmark.pageIndex, '不指定页码时打开她最后读到的那一页');
    assert.equal(r.json.data.text, LONG.slice(r.json.data.page.startOffset, r.json.data.page.endOffset));
    assert.equal(JSON.stringify(r.json).includes('客观主线只在后台'), false);
    r = await get('reading/' + encodeURIComponent(fx.book.id) + '?page=0');
    assert.equal(r.status, 200);
    assert.equal(r.json.data.page.index, 0);
    assert.equal(r.json.data.text, LONG.slice(0, r.json.data.page.endOffset));
    assert.ok(r.json.data.bookmark.pageIndex > 0, '主人翻回第一页不带动她的书签');
    for (const query of ['page=-1', 'page=abc', 'page=1.5', 'page=01', 'page=99999']) {
      r = await get('reading/' + encodeURIComponent(fx.book.id) + '?' + query);
      assert.ok([400, 409, 422].includes(r.status), `${query} 应为可读的输入/范围错误，实际 ${r.status}`);
      assert.equal(r.json.ok, false);
    }
    r = await get('reading/' + encodeURIComponent('missing-book'));
    assert.ok([400, 404].includes(r.status));
    assert.equal(r.json.ok, false);
    assert.equal(Object.hasOwn(r.json, 'data'), false);
    r = await get('reading/' + encodeURIComponent(fx.book.id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 404);
    r = await get('reading/%E0%A4');
    assert.equal(r.status, 400);
    assert.equal(fx.calls(), 1);
  } finally { await api.close(); await fx.app.close(); await fx.cleanup(); }
});
