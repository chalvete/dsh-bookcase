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
const classes = node => String(node.props.className || '').split(/\s+/).filter(Boolean);
const at = '2026-12-20T20:00:00.000Z';
const note = (id, kind, extra = {}) => ({
  id: 'note-' + id, kind, bookId: 'book-1', bookTitle: '雨夜', bookAvailable: true, body: '她自己的话 ' + id, createdAt: at, updatedAt: at, version: 'v1', ...extra,
});

test('主人原文页：感想只在对应段尾、批注只在对应原句后露折叠入口；默认不合上也不展开，字和顺序一个不改', async () => {
  const { exports } = await loadClient();
  const text = '风吹过来。她就笑了。雨还在下。';
  const page = { index: 0, totalPages: 2, charsPerPage: 640, startOffset: 0, endOffset: 15, startChar: 0, endChar: 15 };
  const data = { book: { id: 'book-1', title: '雨夜' }, version: 'v1', page, text, bookmark: null };
  const r1 = note('r1', 'reflection', { startOffset: 0, endOffset: 10, context: '风吹过来。她就笑了。', body: '这一段让她想起傍晚。' });
  const r2 = note('r2', 'reflection', { startOffset: 0, endOffset: 10, context: '风吹过来。她就笑了。', body: '第二条感想也贴在段末。' });
  const a1 = note('a1', 'annotation', { sentenceStart: 5, sentenceEnd: 10, sentenceText: '她就笑了。', quoteText: '笑了笑', body: '这句让她停了一下。' });
  const a2 = note('a2', 'annotation', { sentenceStart: 5, sentenceEnd: 10, sentenceText: '她就笑了。', quoteText: '她就笑了。', body: '第二条批注也在这一句旁。' });
  const wrongVersion = note('old', 'annotation', { version: 'v0', sentenceStart: 0, sentenceEnd: 5, sentenceText: '风吹过来。', quoteText: '风吹', body: '旧版本不应贴到新版原句。' });
  const wrongBook = note('other', 'reflection', { bookId: 'book-2', endOffset: 10, startOffset: 0, context: '别书', body: '别的书不串过来。' });
  const future = note('future', 'annotation', { sentenceStart: 15, sentenceEnd: 20, sentenceText: '又起风了。', quoteText: '又起风', body: '后一句写在下一页，不提前跑出来。' });
  const view = { book: data.book, data, loading: false, error: null };
  const tree = exports.OwnerReader({ view, notes: [r1, r2, a1, a2, wrongVersion, wrongBook, future], onBack() {}, onPage() {}, onRefresh() {} });
  const textBody = nodes(tree, n => n.props.className === 'bk-reader-text')[0];
  assert.equal(textBody.type, 'div');
  assert.equal(textBody.children.filter(child => typeof child === 'string').join(''), text, '原文一字不差、顺序不动；小记是独立节点');
  const inline = nodes(tree, n => classes(n).includes('bk-inline-notes'));
  assert.equal(inline.length, 2, '同一句两条合用一个入口，同一段两条合用一个入口');
  assert.ok(inline.every(d => d.type === 'details' && !Object.hasOwn(d.props, 'open')), '原生 details 默认折叠，不默认展开');
  const annotation = inline.find(d => d.props['data-note-kind'] === 'annotation'), reflection = inline.find(d => d.props['data-note-kind'] === 'reflection');
  assert.match(textOf(annotation.children[0]), /她对这句的批注 · 2 条/); assert.match(textOf(reflection.children[0]), /她读到这里的感想 · 2 条/);
  assert.equal(textOf(annotation.children[0]).includes('这句让她停了一下'), false, '不展开时标签只露条数，正文在折叠内容里');
  const noteBodies = d => nodes(d, n => classes(n).includes('bk-inline-note')).map(textOf);
  assert.deepEqual(noteBodies(annotation), [a1.body, a2.body]); assert.deepEqual(noteBodies(reflection), [r1.body, r2.body], '旧到大新，原文顺序不变');
  assert.ok(textOf(annotation).includes('她亲笔写给这句的话') && !textOf(annotation).includes('她就笑了。'), '入口旁就是原句；展开只添她的旧话，不把原句或后台摘要重复混入');
  assert.equal(textOf(tree).includes(wrongVersion.body), false); assert.equal(textOf(tree).includes(wrongBook.body), false); assert.equal(textOf(tree).includes(future.body), false);
  assert.deepEqual(textBody.children.map(child => typeof child === 'string' ? child : child.props['data-note-kind']), ['风吹过来。她就笑了。', 'annotation', 'reflection', '雨还在下。']);
  assert.equal(textBody.children[0], text.slice(0, 10), '她笑的整句仍连续，不在句中断开原文');
  assert.equal(textBody.children[1], annotation); assert.equal(textBody.children[2], reflection, '批注紧跟钉住的完整句末，感想紧跟读过的段尾；恰同一位置时批注在前' );
  for (const bad of ['input', 'textarea', 'button', 'form', 'select']) assert.equal(nodes(textBody, n => n.type === bad).length, 0, '原文与小记旁没有编辑/代写/删除控件：' + bad);
  assert.equal(nodes(inline, n => n.props.contentEditable !== undefined || n.props.onClick || n.props.onChange).length, 0);
  assert.equal(/客观主线|自动摘要/.test(textOf(tree)), false, '她本人的字与后台理解账不混');
});

test('原文页跨页：原句或段尾属于哪页就在哪页出现一次，不重复不早露；长句结束页才附入口', async () => {
  const { exports } = await loadClient();
  const text = '第一句很长很长。第二句。第三句。';
  const firstEnd = text.indexOf('。') + 1, secondEnd = text.indexOf('。', firstEnd) + 1;
  const book = { id: 'book-1', title: '雨夜' }, version = 'v1';
  const annotation = note('a', 'annotation', { sentenceStart: 0, sentenceEnd: firstEnd, sentenceText: '第一句很长很长。', quoteText: '第一句', body: '钉在长句末尾。' });
  const reflection = note('r', 'reflection', { startOffset: 0, endOffset: secondEnd, context: '第一句很长很长。第二句。', body: '钉在第二句后的段尾。' });
  const page0 = { index: 0, totalPages: 3, charsPerPage: 4, startOffset: 0, endOffset: 6, startChar: 0, endChar: 6 };
  const page1 = { index: 1, totalPages: 3, charsPerPage: 4, startOffset: 6, endOffset: secondEnd, startChar: 6, endChar: secondEnd };
  const page2 = { index: 2, totalPages: 3, charsPerPage: 4, startOffset: secondEnd, endOffset: text.length, startChar: secondEnd, endChar: text.length };
  const forPage = page => exports.buildReaderPassage({ book, version, page, text: text.slice(page.startOffset, page.endOffset), bookmark: null }, null, [annotation, reflection]);
  const p0 = forPage(page0), p1 = forPage(page1), p2 = forPage(page2);
  assert.equal(p0.nodes.some(n => n.props?.['data-note-kind'] === 'annotation'), false, '长句还没在原页结束，不把批注提前塞在半个句子上');
  assert.equal(p0.nodes.some(n => n.props?.['data-note-kind'] === 'reflection'), false);
  assert.equal(p1.nodes.filter(n => n.props?.['data-note-kind'] === 'annotation').length, 1, '批注只在完整原句结束的那一页出现');
  assert.equal(p1.nodes.filter(n => n.props?.['data-note-kind'] === 'reflection').length, 1, '感想只在段尾那页出现');
  assert.equal(p2.nodes.some(n => n.props?.['data-note-kind']), false, '下一页不再复制入口');
  assert.equal(p0.nodes.join(''), text.slice(0, 6)); assert.equal(p1.nodes.filter(n => typeof n === 'string').join(''), text.slice(6, secondEnd)); assert.equal(p2.nodes.join(''), text.slice(secondEnd));
  const beforeVersion = exports.buildReaderPassage({ book, page: page1, text: text.slice(6, secondEnd), bookmark: null }, null, [annotation, reflection]);
  assert.equal(beforeVersion.nodes.some(n => n.props?.['data-note-kind']), false, '没带原文版本时不硬贴');
});

test('主人的读书小记：按原书分组收起，点开才是两种本人小记；永久删书仍保留，原句与她的想法分开，整页只读', async () => {
  const { exports } = await loadClient();
  const available = [
    note('r1', 'reflection', { bookId: 'b-now', bookTitle: '雨夜', startOffset: 0, endOffset: 10, context: '风吹过来。她就笑了。', body: '这一段让她想起傍晚。', createdAt: '2026-12-19T20:00:00.000Z', updatedAt: '2026-12-19T20:00:00.000Z' }),
    note('a1', 'annotation', { bookId: 'b-now', bookTitle: '雨夜', sentenceStart: 5, sentenceEnd: 10, sentenceText: '她就笑了。', quoteText: '笑了笑', body: '这句让她停了一下。', createdAt: '2026-12-19T20:01:00.000Z', updatedAt: '2026-12-19T20:02:00.000Z' }),
  ];
  const orphan = [
    note('old', 'annotation', { bookId: 'b-gone', bookTitle: '旧书', bookAvailable: false, sentenceStart: 0, sentenceEnd: 4, sentenceText: '风停了。', quoteText: '风停了。', body: '原书删掉之后仍然留着的想法。', createdAt: '2026-12-20T21:00:00.000Z', updatedAt: '2026-12-20T21:00:00.000Z' }),
  ];
  const tree = exports.JournalPanel({ notes: [...available, ...orphan] });
  assert.equal(tree.props['aria-labelledby'], 'bk-journal-title');
  assert.match(textOf(tree), /她的读书小记.*3 条 · 主人只读/);
  const details = nodes(tree, n => classes(n).includes('bk-journal'))[0];
  assert.equal(details.type, 'details'); assert.equal(Object.hasOwn(details.props, 'open'), false, '小记册默认收起，主人点开才看正文');
  assert.match(textOf(details.children[0]), /翻看她的感想和批注.*只读/);
  assert.equal(textOf(details.children[0]).includes('这段让她'), false);
  const books = nodes(details, n => classes(n).includes('bk-journal-book'));
  assert.deepEqual(books.map(b => b.props['data-journal-book']), ['b-gone', 'b-now'], '按原书分组，最近有改动的书排前面');
  assert.match(textOf(books[0]), /《旧书》.*原书已不在书架 · 小记永久保留/); assert.equal(textOf(books[1]).includes('原书已不在'), false);
  const articles = nodes(details, n => classes(n).includes('bk-journal-note'));
  assert.equal(articles.length, 3); assert.deepEqual(articles.map(n => n.props['data-note-id']), ['note-old', 'note-r1', 'note-a1']);
  const old = articles[0], r = articles[1], a = articles[2];
  assert.equal(old.props['data-note-kind'], 'annotation'); assert.ok(textOf(old).includes('钉住的原句风停了。') && textOf(old).includes('原书删掉之后仍然留着的想法。'));
  assert.match(textOf(r), /段末感想.*写于 \d{2}\/\d{2} \d{2}:\d{2}.*她读到的原文尾巴风吹过来。她就笑了。.*这一段让她想起傍晚。.*她自己写的 · 主人只读/);
  assert.match(textOf(a), /句级批注.*写于 \d{2}\/\d{2} \d{2}:\d{2}.*改于 \d{2}\/\d{2} \d{2}:\d{2}.*钉住的原句她就笑了。.*她当时摘出的原话：笑了笑.*这句让她停了一下。/);
  const anchor = nodes(a, n => classes(n).includes('bk-journal-anchor'))[0], body = nodes(a, n => classes(n).includes('bk-journal-bodytext'))[0];
  assert.ok(textOf(anchor).includes('她就笑了。') && !textOf(anchor).includes('这句让她停了一下'), '原句和她的想法是两个独立字段');
  assert.equal(textOf(body), '这句让她停了一下。', '小记正文只呈现她本人写的短批注，不混入原句或摘要');
  assert.equal(nodes(tree, n => n.props.contentEditable !== undefined || n.props.onClick || n.props.onChange || ['input', 'textarea', 'button', 'form', 'select'].includes(n.type)).length, 0, '主人只读：没有代写、修改、删除或提交入口');
  assert.equal(/客观主线|书柜总结|自动摘要/.test(textOf(tree)), false);
  const empty = exports.JournalPanel({ notes: [] });
  assert.match(textOf(empty), /她的读书小记.*还没有小记.*这一页还空着.*没写也没关系/); assert.equal(nodes(empty, n => n.type === 'details').length, 0);
});

test('客户端接线：定期只读拉取小记，原文页带入 notes，主面板一直挂着小记册；样式有折叠/移动端规则', async () => {
  const { code } = await loadClient();
  for (const marker of ["apiGet('notes')", 'setNotes(Array.isArray(nextNotes)', 'h(OwnerReader, { view: readerView, notes,', 'h(JournalPanel, { notes })', 'function buildReaderPassage(data, bookmark, notes)', "data-note-kind': kind", '.bk-inline-notes{', '.bk-inline-notes[open]{', '.bk-inline-notes summary::-webkit-details-marker{display:none}', '.bk-journal{', '.bk-journal>summary::-webkit-details-marker{display:none}', '@media(max-width:680px){.bk-journal-body', 'prefers-reduced-motion']) assert.ok(code.includes(marker), marker);
  assert.equal((code.match(/apiPost\('notes/g) || []).length, 0, '主人页面只 GET 小记，从不 POST 修改');
});
