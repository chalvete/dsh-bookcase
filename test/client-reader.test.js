import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, '..', 'lib', 'client.js');
let cached;

async function loadClient() {
  if (cached) return cached;
  const code = await readFile(sourcePath, 'utf8');
  let definition;
  vm.runInNewContext(code, { window: { __ModuleLoader__: { load(value) { definition = value; } } } }, { filename: 'client.js' });
  const React = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children: children.flat(Infinity) }; },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}]; },
    useEffect() {}, useRef(initial) { return { current: initial }; },
  };
  cached = { exports: definition.factory(name => { assert.equal(name, 'react'); return React; }), code };
  return cached;
}

function nodes(root, predicate, found = []) {
  if (!root || typeof root !== 'object') return found;
  if (Array.isArray(root)) { root.forEach(item => nodes(item, predicate, found)); return found; }
  if (predicate(root)) found.push(root);
  (root.children || []).forEach(child => nodes(child, predicate, found));
  return found;
}

function textOf(node) {
  if (node === null || node === undefined || node === false) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return (node.children || []).map(textOf).join('');
}

function view(overrides = {}) {
  const page = { index: 1, totalPages: 7, charsPerPage: 640, startOffset: 640, endOffset: 1280, startChar: 640, endChar: 1280, ...(overrides.page || {}) };
  const bookmark = Object.hasOwn(overrides, 'bookmark') ? overrides.bookmark : { status: 'reading', offset: 700, charsRead: 700, totalChars: 4480, pageIndex: 1, updatedAt: '2026-12-20T08:31:30.183Z' };
  const text = overrides.text ?? ('甲'.repeat(60) + '乙'.repeat(60));
  const data = Object.hasOwn(overrides, 'data') ? overrides.data : { book: { id: 'x', title: '《测试长书》 上' }, page, text, bookmark };
  return { book: { id: 'x', title: '《测试长书》 上' }, data, loading: overrides.loading ?? false, error: overrides.error ?? null };
}

test('主人Reader渲染：只给原文与她最后停点的一枚书签，原文中途标出，不渲染后台摘要或私人批注', async () => {
  const { exports } = await loadClient();
  const calls = [];
  const tree = exports.OwnerReader({ view: view(), onBack: () => calls.push('back'), onPage: n => calls.push(['page', n]), onRefresh: () => calls.push('refresh') });
  const ribbons = nodes(tree, n => String(n.props.className || '').split(' ').includes('bk-ribbon'));
  assert.equal(ribbons.length, 1, '当前页最多一枚伴读书签');
  const ribbonText = textOf(ribbons[0]);
  assert.match(ribbonText, /伴读书签 · 她最后读到了这里/);
  assert.match(ribbonText, /已读 700 \/ 4,480 字/);
  const textBody = nodes(tree, n => n.props.className === 'bk-reader-text')[0];
  assert.equal(textBody.type, 'div', '带书签的正文仍用保留空白换行的容器，不把块级标记塞进段落内');
  assert.deepEqual(textBody.children.map(textOf), ['甲'.repeat(60), ribbonText, '乙'.repeat(60)], '标记准确插在她停下的原文位置，原文不丢字、不乱序');
  const allText = textOf(tree);
  assert.match(allText, /这里翻页不会改她的书签，也不会叫她读/);
  assert.equal(/客观主线|自动摘要|她的感想|句级批注/.test(allText), false, '自动摘要和未做的感想批注都不在主人阅读界面');
  assert.equal(nodes(tree, n => ['thread', 'open', 'people', 'notes', 'annotations'].some(key => Object.hasOwn(n.props, key))).length, 0);
  const pins = nodes(tree, n => n.props.className === 'bk-reader-pin');
  assert.equal(pins.length, 1, '全书只有一个最后位置标记');
  assert.equal(pins[0].props.style.left, 700 / 4480 * 100 + '%');
  assert.equal(nodes(tree, n => n.props.className === 'bk-reader-controls')[0].props.role, 'navigation');
  assert.equal(nodes(tree, n => n.props['aria-label'] === '上一页')[0].props.disabled, false);
  assert.equal(nodes(tree, n => n.props['aria-label'] === '下一页')[0].props.disabled, false);
  nodes(tree, n => n.props['aria-label'] === '上一页')[0].props.onClick();
  nodes(tree, n => n.props['aria-label'] === '下一页')[0].props.onClick();
  nodes(tree, n => n.props.className === 'bk-reader-action' && textOf(n) === '刷新')[0].props.onClick();
  nodes(tree, n => n.props.className === 'bk-reader-action' && /返回书架/.test(textOf(n)))[0].props.onClick();
  assert.deepEqual(calls, [['page', 0], ['page', 2], 'refresh', 'back']);
});

test('翻到别页：不复制书签，只给一个回她书签的定位按钮；到首尾正确禁用翻页', async () => {
  const { exports } = await loadClient();
  const calls = [];
  const tree = exports.OwnerReader({ view: view({ page: { index: 0, startOffset: 0, endOffset: 640 } }), onBack() {}, onPage: n => calls.push(n), onRefresh() {} });
  assert.equal(nodes(tree, n => n.props.className === 'bk-ribbon').length, 0, '不在停点那页时不伪造第二枚书签');
  assert.equal(nodes(tree, n => n.props.className === 'bk-reader-pin').length, 1, '进度轨仍只有一个她的书签点');
  assert.match(textOf(tree), /她的书签在另一页，停在她上次读到的地方。/);
  assert.match(textOf(tree), /第 1 \/ 7 页/);
  assert.equal(nodes(tree, n => n.props['aria-label'] === '上一页')[0].props.disabled, true);
  assert.equal(nodes(tree, n => n.props['aria-label'] === '下一页')[0].props.disabled, false);
  const backToBookmark = nodes(tree, n => n.props.className === 'bk-reader-return')[0];
  assert.match(textOf(backToBookmark), /回到她的书签/);
  backToBookmark.props.onClick();
  assert.deepEqual(calls, [1]);
  const last = exports.OwnerReader({ view: view({ page: { index: 6, startOffset: 3840, endOffset: 4480 } }), onBack() {}, onPage() {}, onRefresh() {} });
  assert.equal(nodes(last, n => n.props['aria-label'] === '上一页')[0].props.disabled, false);
  assert.equal(nodes(last, n => n.props['aria-label'] === '下一页')[0].props.disabled, true);
});

test('读完、原书变过、未读书和加载失败：书签语义清楚，加载只显示原文占位', async () => {
  const { exports } = await loadClient();
  const finished = exports.OwnerReader({ view: view({ page: { index: 6, startOffset: 3840, endOffset: 4480 }, text: '尾'.repeat(80), bookmark: { status: 'finished', offset: 4480, charsRead: 4480, totalChars: 4480, pageIndex: 6, updatedAt: null } }), onBack() {}, onPage() {}, onRefresh() {} });
  assert.match(textOf(nodes(finished, n => n.props.className === 'bk-ribbon')[0]), /她读到了全书结尾/);
  assert.equal(nodes(finished, n => n.props['aria-label'] === '下一页')[0].props.disabled, true);
  const changed = exports.OwnerReader({ view: view({ bookmark: { status: 'changed', offset: null, charsRead: 700, totalChars: 900, pageIndex: null, updatedAt: null } }), onBack() {}, onPage() {}, onRefresh() {} });
  assert.match(textOf(changed), /原书内容变过，她的旧书签没有套到这份原文上/);
  assert.equal(nodes(changed, n => n.props.className === 'bk-ribbon').length, 0);
  assert.equal(nodes(changed, n => n.props.className === 'bk-reader-pin').length, 0);
  assert.match(textOf(changed), /旧书签不套到新原文/);
  const unread = exports.OwnerReader({ view: view({ bookmark: null }), onBack() {}, onPage() {}, onRefresh() {} });
  assert.match(textOf(unread), /她还没有留下阅读书签/);
  assert.equal(nodes(unread, n => n.props.className === 'bk-reader-pin').length, 0);
  const loading = exports.OwnerReader({ view: view({ data: null, loading: true }), onBack() {}, onPage() {}, onRefresh() {} });
  assert.match(textOf(loading), /正在翻开原文…/);
  assert.equal(nodes(loading, n => n.props.className === 'bk-reader-controls').length, 0);
});

test('书柜预算卡：显示今日估算、额度、使用进度和最近请求；保存传数字、留空传 null，到线明确显示停手', async () => {
  const { exports } = await loadClient();
  assert.equal(typeof exports.BudgetCard, 'function');
  const saved = [];
  const budget = { available: true, currency: 'CNY', daily: 5, blocked: false, today: { yuan: 0.00694, calls: 2, okCalls: 2, failedCalls: 0, unpricedCalls: 0, recent: [{ at: '2026-12-20T08:31:30.183Z', status: 'ok', yuan: 0.003012 }, { at: '2026-12-20T08:24:40.512Z', status: 'ok', yuan: 0.003931 }] } };
  const tree = exports.BudgetCard({ budget, onSave: async value => { saved.push(value); return value === null ? '已改为不限额' : '已保存'; } });
  const copy = textOf(tree);
  assert.match(copy, /云端跟读预算/);
  assert.match(copy, /¥0\.0069/);
  assert.match(copy, /\/ ¥5\.00 每天/);
  assert.match(copy, /只计书柜后台/);
  assert.match(copy, /成功记入 2 次/);
  assert.match(copy, /最近请求/);
  assert.match(copy, /已整理/);
  assert.equal(/苏虹|主线|thought|感想|批注/.test(copy), false, '预算卡只显示花费元数据，不显示书中内容或摘要');
  const meter = nodes(tree, n => n.props.role === 'progressbar')[0];
  assert.equal(meter.props['aria-valuenow'], 0);
  assert.equal(meter.children[0].props.style.width, '0%');
  const form = nodes(tree, n => n.props.className === 'bk-budget-form')[0];
  assert.equal(nodes(tree, n => n.props.id === 'bk-budget-daily')[0].props.value, '5');
  await form.props.onSubmit({ preventDefault() {} });
  assert.deepEqual(saved, [5]);

  const unlimited = exports.BudgetCard({ budget: { ...budget, daily: null, today: { ...budget.today, yuan: 0.001 } }, onSave: async value => { saved.push(value); return '已改为不限额'; } });
  assert.match(textOf(unlimited), /不限额/);
  assert.equal(nodes(unlimited, n => n.props.role === 'progressbar').length, 0);
  assert.equal(nodes(unlimited, n => n.props.id === 'bk-budget-daily')[0].props.value, '');
  await nodes(unlimited, n => n.props.className === 'bk-budget-form')[0].props.onSubmit({ preventDefault() {} });
  assert.deepEqual(saved, [5, null]);

  const stopped = exports.BudgetCard({ budget: { ...budget, daily: 0.006, blocked: true, today: { ...budget.today, yuan: 0.00694, calls: 3, okCalls: 1, failedCalls: 2, unpricedCalls: 1, recent: [{ at: '2026-12-20T08:40:00.000Z', status: 'failed', yuan: null }] } }, onSave: async () => 'ok' });
  assert.equal(stopped.props['data-budget-state'], 'stopped');
  assert.match(textOf(stopped), /今日已到线 · 整理暂停/);
  assert.match(textOf(stopped), /不再发起新的云端整理，原文阅读和书签照常/);
  assert.match(textOf(stopped), /未采用 2 次/);
  assert.match(textOf(stopped), /1 次没回报用量，估算可能偏低/);
  assert.match(textOf(stopped), /用量未回报/);
  assert.equal(nodes(stopped, n => n.props.role === 'progressbar')[0].props['aria-valuenow'], 100);

  const broken = exports.BudgetCard({ budget: { ...budget, available: false, warning: '预算账文件暂时读不了，云端整理先停手' }, onSave: async () => 'ok' });
  assert.match(textOf(broken), /云端整理先停手/);
  assert.equal(nodes(broken, n => n.props.id === 'bk-budget-daily')[0].props.disabled, true);
  assert.equal(nodes(broken, n => n.props.type === 'submit')[0].props.disabled, true);

  const { code } = await loadClient();
  for (const marker of ["apiGet('budget')", "apiPost('budget', { daily: value })", 'h(BudgetCard, { budget, onSave: saveBudget })', '.bk-budget{', '.bk-budget-meter i{', '.bk-budget-over .bk-budget-state{']) assert.ok(code.includes(marker), marker);
});

test('推荐卡：只有支持的 GitHub TXT 才出现「同意并加入书柜」；下载失败可重试，入柜后不假撤回', async () => {
  const { exports } = await loadClient();
  const base = { id: 'rec-1', title: '她感兴趣的新书', reference: { kind: 'external-url', url: 'https://github.com/alice/books/blob/main/book.txt' }, transfer: { kind: 'github-txt', supported: true }, note: '觉得你会喜欢。', recommendedAt: '2026-12-20T10:00:00.000Z', status: 'interested' };
  const calls = [];
  const runAction = (record, action) => calls.push([record.id, action]);
  let tree = exports.RecordCard({ record: base, busy: {}, runAction });
  let buttons = nodes(tree, n => n.type === 'button');
  assert.deepEqual(buttons.map(textOf), ['同意并加入书柜', '先不答应']);
  assert.equal(buttons[0].props.disabled, false);
  assert.match(textOf(tree), /点一次「同意并加入书柜」.*从 GitHub 下载.*检查.*本地书架/);
  assert.match(textOf(tree), /公开 GitHub TXT/);
  buttons[0].props.onClick();
  assert.deepEqual(calls, [['rec-1', 'approve']]);

  tree = exports.RecordCard({ record: { ...base, delivery: { state: 'failed', error: 'GitHub 限流了。' } }, busy: {}, runAction });
  assert.equal(tree.props['data-delivery'], 'failed');
  buttons = nodes(tree, n => n.type === 'button');
  assert.deepEqual(buttons.map(textOf), ['同意并加入书柜', '先不答应']);
  assert.match(textOf(tree), /入柜失败/);
  assert.match(textOf(tree), /上次从 GitHub 入柜没成功：GitHub 限流了。.*可以再点同意重试/);

  tree = exports.RecordCard({ record: { ...base, delivery: { state: 'downloading' } }, busy: {}, runAction });
  assert.deepEqual(nodes(tree, n => n.type === 'button').map(textOf), ['正在下载并校验…', '先不答应']);
  assert.equal(nodes(tree, n => n.type === 'button').every(n => n.props.disabled), true);
  assert.match(textOf(tree), /正在从 GitHub 下载并校验/);

  const web = exports.RecordCard({ record: { ...base, title: '番茄上的书', reference: { kind: 'external-url', url: 'https://fanqienovel.com/page/123' }, transfer: { supported: false, reason: '只收 GitHub TXT' } }, busy: {}, runAction });
  assert.deepEqual(nodes(web, n => n.type === 'button').map(textOf), ['先不答应']);
  assert.match(textOf(web), /这个来源现在还不能加入书柜/);

  const installed = exports.RecordCard({ record: { ...base, status: 'approved', delivery: { state: 'installed', chars: 12345 } }, busy: {}, runAction });
  assert.equal(nodes(installed, n => n.type === 'button').length, 0, '入柜后不显示会把已下载文件留在书架上的假撤回按钮');
  assert.match(textOf(installed), /已经从 GitHub 下载、校验并加入她的书架，共 12,345 字/);
  assert.match(textOf(installed), /她可以自己决定什么时候翻开/);

  const local = exports.RecordCard({ record: { ...base, reference: { kind: 'local-book', bookId: 'x' }, transfer: undefined }, busy: {}, runAction });
  assert.deepEqual(nodes(local, n => n.type === 'button').map(textOf), ['同意她读', '先不答应']);

  const { code } = await loadClient();
  for (const marker of ['同意并加入书柜', '正在下载并校验…', "button('approve'", 'updated.delivery?.state', 'data-delivery']) assert.ok(code.includes(marker), marker);
});

test('本机 TXT 预览：先显示文件名、大小、字数和真实开头，确认才保存；取消不传文件；界面不出现云端摘要', async () => {
  const { exports } = await loadClient();
  const calls = [];
  const selection = { file: { name: '测试.txt' }, fileName: '测试.txt', title: '测试', size: 1536, chars: 2048, preview: '第一段正文从这里开始。', truncated: true };
  let tree = exports.ImportPreview({ selection, busy: false, onConfirm: () => calls.push('confirm'), onCancel: () => calls.push('cancel') });
  assert.equal(tree.props['aria-label'], '导入本机 TXT 前预览');
  const copy = textOf(tree);
  assert.match(copy, /加入书架前看一眼 · 只在本机处理/);
  assert.match(copy, /测试\.txt · 1\.5 KB · 2,048 字/);
  assert.match(copy, /第一段正文从这里开始。 …/);
  assert.equal(/thread|自动摘要|感想|云端跟读/.test(copy), false);
  let buttons = nodes(tree, n => n.type === 'button');
  assert.deepEqual(buttons.map(textOf), ['确认加入书架', '取消']);
  assert.equal(buttons.every(n => n.props.disabled === false), true);
  buttons[0].props.onClick();
  buttons[1].props.onClick();
  assert.deepEqual(calls, ['confirm', 'cancel']);

  tree = exports.ImportPreview({ selection, busy: true, onConfirm() { assert.fail('保存中不重复传'); }, onCancel() { assert.fail('保存中不能取消'); } });
  buttons = nodes(tree, n => n.type === 'button');
  assert.deepEqual(buttons.map(textOf), ['正在保存…', '取消']);
  assert.equal(buttons.every(n => n.props.disabled), true);

  const { code } = await loadClient();
  for (const marker of ["type: 'file'", "accept: '.txt,text/plain'", '导入本机 TXT', '选择本机 TXT 文件', 'MAX_IMPORT_BYTES = 32 * 1024 * 1024', 'apiPostBinary', 'function ImportPreview', '.bk-import-preview{', '.bk-import-excerpt{']) assert.ok(code.includes(marker), marker);
  assert.match(code, /TextDecoder\('utf-8', \{ fatal: true \}\)/);
  assert.match(code, /确认加入书架/);
  assert.equal(/autoSave|自动导入|导入后自动读/.test(code), false, '没有选文件就自动入库或自动翻她书的路径');
});

test('书架分页：每页15本；15本不分页，16和30本分两页，页码越界自动夹住且不丢书', async () => {
  const { exports } = await loadClient();
  assert.equal(exports.SHELF_PAGE_SIZE, 15);
  const books = count => Array.from({ length: count }, (_, index) => ({ id: 'book-' + index, title: String(index + 1).padStart(2, '0') }));
  let page = exports.paginateShelf([], 0);
  assert.deepEqual({ items: page.items.length, current: page.current, totalPages: page.totalPages, start: page.start, end: page.end, totalBooks: page.totalBooks }, { items: 0, current: 0, totalPages: 1, start: 0, end: 0, totalBooks: 0 });
  page = exports.paginateShelf(books(15), 7);
  assert.equal(page.totalPages, 1); assert.equal(page.current, 0); assert.equal(page.items.length, 15); assert.equal(page.start, 0); assert.equal(page.end, 15);
  page = exports.paginateShelf(books(16), 0);
  assert.deepEqual({ totalPages: page.totalPages, start: page.start, end: page.end, ids: page.items.map(b => b.id) }, { totalPages: 2, start: 0, end: 15, ids: books(15).map(b => b.id) });
  page = exports.paginateShelf(books(16), 1);
  assert.equal(page.items.length, 1); assert.equal(page.items[0].id, 'book-15'); assert.equal(page.start, 15); assert.equal(page.end, 16);
  page = exports.paginateShelf(books(30), 99);
  assert.deepEqual({ current: page.current, totalPages: page.totalPages, start: page.start, end: page.end, totalBooks: page.totalBooks, first: page.items[0].id, last: page.items.at(-1).id }, { current: 1, totalPages: 2, start: 15, end: 30, totalBooks: 30, first: 'book-15', last: 'book-29' });
  assert.equal(exports.paginateShelf(books(45), -3).current, 0);
  assert.equal(exports.paginateShelf(books(46), 3).items.length, 1);

  const calls = [];
  const first = exports.ShelfPager({ page: exports.paginateShelf(books(30), 0), onPage: n => calls.push(n) });
  const buttons = nodes(first, n => n.type === 'button');
  assert.deepEqual(buttons.map(textOf), ['上一页', '1', '2', '下一页']);
  assert.equal(buttons[0].props.disabled, true); assert.equal(buttons[1].props['aria-current'], 'page'); assert.equal(buttons[3].props.disabled, false);
  assert.match(textOf(first), /第 1 \/ 2 页 · 本页 1–15，共 30 本/);
  buttons[2].props.onClick(); buttons[3].props.onClick();
  assert.deepEqual(calls, [1, 1]);
  const last = exports.ShelfPager({ page: exports.paginateShelf(books(30), 1), onPage() {} });
  const endButtons = nodes(last, n => n.type === 'button');
  assert.equal(endButtons[0].props.disabled, false); assert.equal(endButtons.at(-1).props.disabled, true);
  assert.match(textOf(last), /第 2 \/ 2 页 · 本页 16–30，共 30 本/);
  assert.equal(exports.ShelfPager({ page: exports.paginateShelf(books(15), 0), onPage() {} }), null);
});

test('每张书卡有明确的移出入口；回收站展示副本/书签/伴读记忆并可恢复，永久清空另走确认', async () => {
  const { exports, code } = await loadClient();
  const calls = [];
  const book = { id: 'x', title: '书柜新书排版样书-可删', status: 'unread', progress: { charsRead: 0, totalChars: 618 }, percent: 0 };
  const card = exports.BookCard({ book, index: 2, shelf: { currentBookId: null }, onOpen: b => calls.push(['open', b]), onDelete: b => calls.push(['delete', b]) });
  assert.match(textOf(card), /NO\. 03/);
  const cardButtons = nodes(card, n => n.type === 'button');
  assert.deepEqual(cardButtons.map(textOf), ['翻开原文→', '移出书柜…']);
  assert.equal(cardButtons[1].props['aria-label'], '把《书柜新书排版样书-可删》移出书柜');
  cardButtons[1].props.onClick(); cardButtons[0].props.onClick();
  assert.deepEqual(calls.map(item => item[0]), ['delete', 'open']);

  const items = [
    { id: 'trash-one', bookId: 'x', title: '她读过的那本', fileName: '读过.txt', bytes: 2048, trashedAt: '2026-12-20T09:50:00.000Z', bookmark: { charsRead: 2404 }, memory: { hadLedger: true, notes: 2, pending: 1 } },
    { id: 'trash-two', bookId: 'y', title: '还没翻开的那本', fileName: '新书.txt', bytes: 900, trashedAt: '2026-12-20T09:51:00.000Z', bookmark: null, memory: null },
  ];
  let tree = exports.TrashPanel({ items, busy: {}, onClose: () => calls.push('close'), onRestore: item => calls.push(['restore', item.id]), onPurge: item => calls.push(['purge', item.id]), onEmpty: () => calls.push('empty') });
  let copy = textOf(tree);
  assert.match(copy, /书柜回收站 · 2 本/);
  assert.match(copy, /TXT 副本、书签和伴读记忆都留在这里，可以恢复；永久清空后不能再找回/);
  assert.match(copy, /她读过的那本/);
  assert.match(copy, /书签：已读 2,404 字 · 伴读记忆：有阅读账、2 段笔记、1 段待整理/);
  assert.match(copy, /还没翻开的那本/);
  assert.match(copy, /书签：还没有读过 · 伴读记忆：没有/);
  let buttons = nodes(tree, n => n.type === 'button');
  assert.deepEqual(buttons.map(textOf), ['清空回收站', '收起', '恢复到书架', '永久删除…', '恢复到书架', '永久删除…']);
  calls.length = 0;
  buttons[0].props.onClick(); buttons[1].props.onClick(); buttons[2].props.onClick(); buttons[3].props.onClick();
  assert.deepEqual(calls, ['empty', 'close', ['restore', 'trash-one'], ['purge', 'trash-one']]);

  tree = exports.TrashPanel({ items, busy: { 'restore:trash-one': true }, onClose() { assert.fail('忙时不能收起'); }, onRestore() {}, onPurge() {}, onEmpty() { assert.fail('忙时不能清空'); } });
  buttons = nodes(tree, n => n.type === 'button');
  assert.equal(textOf(buttons[2]), '正在恢复…'); assert.equal(buttons[2].props.disabled, true); assert.equal(buttons[3].props.disabled, true);
  assert.equal(buttons[0].props.disabled, true); assert.equal(buttons[1].props.disabled, true);

  tree = exports.TrashPanel({ items: [], busy: {}, onClose() {}, onRestore() {}, onPurge() {}, onEmpty() {} });
  assert.match(textOf(tree), /书柜回收站 · 0 本/); assert.match(textOf(tree), /回收站是空的/);
  assert.equal(nodes(tree, n => n.type === 'button').some(n => /清空回收站/.test(textOf(n))), false);

  for (const marker of ['apiGet(\'trash\')', "apiPost('books/trash'", "'/restore'", "'/purge'", "apiPost('trash/empty'", '移出书柜…', '永久删除…', '确认移入回收站', '永久清空回收站里的']) assert.ok(code.includes(marker), marker);
  assert.equal(code.includes('window.confirm('), false, '不用浏览器原生确认框，所有警告和确认都在书柜暖纸面板内');
});

test('删书二次确认：移入回收站可恢复且不动源 TXT；永久删除/清空明确红色警告，不把普通删除做成永久删', async () => {
  const { exports } = await loadClient();
  const calls = [];
  const book = { id: 'x', title: '要删的书' };
  let tree = exports.ConfirmDialog({ action: { kind: 'trash', book, wasCurrent: true }, busy: false, onConfirm: () => calls.push('confirm'), onCancel: () => calls.push('cancel') });
  let dialog = nodes(tree, n => n.props.role === 'alertdialog')[0];
  assert.ok(dialog); assert.equal(dialog.props['aria-modal'], 'true'); assert.equal(dialog.props['data-confirm-kind'], 'trash');
  let copy = textOf(tree);
  assert.match(copy, /把《要删的书》移进回收站？/);
  assert.match(copy, /TXT 副本、她的书签和这本书的伴读记忆会一起移进回收站/);
  assert.match(copy, /现在不会永久删，之后可以从回收站恢复/);
  assert.match(copy, /这是她当前在读的书：移走后她暂时没有当前书，不会自动替她换一本/);
  assert.match(copy, /你最初导入的源 TXT 不会被碰/);
  let buttons = nodes(tree, n => n.type === 'button');
  assert.deepEqual(buttons.map(textOf), ['先不删', '确认移入回收站']);
  assert.equal(buttons[1].props.className.includes('bk-btn-danger'), false, '普通移出是可恢复操作，不伪装成永久删除');
  buttons[0].props.onClick(); buttons[1].props.onClick();
  assert.deepEqual(calls, ['cancel', 'confirm']);

  tree = exports.ConfirmDialog({ action: { kind: 'purge', item: { id: 'trash-one', title: '旧样书' } }, busy: false, onConfirm() {}, onCancel() {} });
  copy = textOf(tree);
  dialog = nodes(tree, n => n.props.role === 'alertdialog')[0];
  assert.equal(dialog.props['data-confirm-kind'], 'purge');
  assert.match(copy, /永久删除《旧样书》？/); assert.match(copy, /真正删除，无法恢复/); assert.match(copy, /费用仍保留记账，不会退费/); assert.match(copy, /源 TXT 不会被碰/);
  buttons = nodes(tree, n => n.type === 'button');
  assert.deepEqual(buttons.map(textOf), ['先不删', '永久删除']); assert.equal(buttons[1].props.className.includes('bk-btn-danger'), true);
  const dangerNote = nodes(tree, n => n.props.className === 'bk-confirm-note')[0]; assert.equal(dangerNote.props['data-danger'], 'true');

  tree = exports.ConfirmDialog({ action: { kind: 'empty', count: 3 }, busy: true, onConfirm() { assert.fail('进行中不重复确认'); }, onCancel() { assert.fail('进行中不能取消'); } });
  copy = textOf(tree); assert.match(copy, /永久清空回收站里的 3 本书？/); assert.match(copy, /全部真正删除，无法恢复/);
  buttons = nodes(tree, n => n.type === 'button'); assert.deepEqual(buttons.map(textOf), ['先不删', '正在处理…']); assert.equal(buttons.every(n => n.props.disabled), true); assert.equal(buttons[1].props.className.includes('bk-btn-danger'), true);
  assert.equal(exports.ConfirmDialog({ action: null, busy: false, onConfirm() {}, onCancel() {} }), null);
});

test('主人阅读器样式与入口：书架有翻开原文按钮，样式包含纸页、书签飘带、页码与进度轨', async () => {
  const { code } = await loadClient();
  for (const marker of ['翻开原文', "'reading/' + encodeURIComponent", 'className: \'bk-reader-book\'', 'className: \'bk-reader-controls\'', 'className: \'bk-ribbon\'', 'ref: rootRef', 'onKeyDown: onRootKeyDown']) assert.ok(code.includes(marker), marker);
  for (const css of ['.bk-book-open{', '.bk-reader-book{', '.bk-ribbon{', '.bk-ribbon-mark{', '.bk-reader-controls{', '.bk-reader-pin{', '.bk-reader-pagebtn:disabled{']) assert.ok(code.includes(css), css);
  assert.equal(code.includes("h('iframe'") || code.includes("h('frame'"), false, '仍为原生 React 界面');
});
