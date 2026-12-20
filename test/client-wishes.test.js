import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let cached;
async function loadClient() {
  if (cached) return cached;
  const code = await readFile(path.resolve(here, '..', 'lib', 'client.js'), 'utf8');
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
function expand(node) {
  if (Array.isArray(node)) return node.map(expand);
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return expand(node.type(node.props));
  return { ...node, children: (node.children || []).map(expand) };
}
const button = (tree, label) => nodes(tree, n => n.type === 'button' && textOf(n) === label)[0];
const base = {
  id: 'wish-00000000-0000-4000-8000-000000000001', status: 'awaiting_owner', title: '旧车站的风', url: 'https://example.com/novel/1',
  reason: '站台那一段让我想起小时候等末班车。', createdAt: '2026-12-20T19:10:00.000Z', updatedAt: '2026-12-20T19:10:01.000Z',
  ownerReply: null, repliedAt: null, respondedAt: null, closedAt: null, attached: null, delivery: null, history: [],
};
function props(overrides = {}) {
  const calls = [];
  return { calls, props: {
    wishes: [], busy: {}, drafts: {}, importSelection: null,
    onDraft: (id, patch) => calls.push(['draft', id, patch]), onReply: (wish, status) => calls.push(['reply', wish.id, status]),
    onAttachLocal: wish => calls.push(['local', wish.id]), onAttachGithub: wish => calls.push(['github', wish.id]), onClearWithdrawn: () => calls.push(['clear']),
    onConfirmImport: () => calls.push(['confirm-import']), onCancelImport: () => calls.push(['cancel-import']), ...overrides,
  } };
}

test('她的心愿区：空态不伪造心愿；待看卡展示她亲手写的三项，回复和四个主人动作都接线', async () => {
  const { exports } = await loadClient();
  let env = props();
  let tree = expand(exports.WishPanel(env.props));
  assert.match(textOf(tree), /她的心愿/); assert.match(textOf(tree), /0 张还在等回应 · 0 张已实现/); assert.match(textOf(tree), /她还没有写下心愿/);
  assert.equal(nodes(tree, n => n.type === 'button').length, 0);

  env = props({ wishes: [base] }); tree = expand(exports.WishPanel(env.props));
  let copy = textOf(tree);
  assert.match(copy, /1 张还在等回应 · 0 张已实现/); assert.match(copy, /《旧车站的风》/); assert.match(copy, /等你看/); assert.match(copy, /她自己写下的想读理由站台那一段让我想起小时候等末班车。/);
  assert.match(copy, /普通读书网页只收心愿，不会自动抓成全文/); assert.match(copy, /不花云端整理费/);
  const source = nodes(tree, n => n.type === 'a')[0]; assert.equal(source.props.href, 'https://example.com/novel/1'); assert.equal(source.props.rel, 'noreferrer noopener');
  const textarea = nodes(tree, n => n.type === 'textarea')[0]; assert.equal(textarea.props.value, ''); assert.equal(textarea.props.maxLength, 1000);
  textarea.props.onChange({ target: { value: '我先帮你留意，别急。' } }); assert.deepEqual(JSON.parse(JSON.stringify(env.calls.at(-1))), ['draft', base.id, { reply: '我先帮你留意，别急。' }]);
  const input = nodes(tree, n => n.type === 'input' && n.props.type === 'url')[0]; assert.equal(input.props.value, ''); input.props.onChange({ target: { value: 'https://github.com/alice/books/blob/main/wind.txt' } });
  assert.deepEqual(JSON.parse(JSON.stringify(env.calls.at(-1))), ['draft', base.id, { url: 'https://github.com/alice/books/blob/main/wind.txt' }]);
  assert.deepEqual(nodes(tree, n => n.type === 'button').map(textOf), ['保存回复', '先收下', '这次先不找', '选择本机 TXT 附上…', '附上并加入书柜']);
  for (const label of ['保存回复', '先收下', '这次先不找', '选择本机 TXT 附上…', '附上并加入书柜']) button(tree, label).props.onClick();
  assert.deepEqual(env.calls.slice(-5), [['reply', base.id, null], ['reply', base.id, 'accepted'], ['reply', base.id, 'deferred'], ['local', base.id], ['github', base.id]]);
  assert.match(copy, /番茄、起点等普通网页仍然只留心愿/); assert.match(copy, /先把文件读在本机预览，确认后才入柜/);
});

test('已收下/先放着显示当前标记可改回来；下载中锁住状态与链接但仍能写留言；失败明示原因并保留已输入链接', async () => {
  const { exports } = await loadClient();
  const accepted = { ...base, status: 'accepted', ownerReply: '收下了，慢慢找。', respondedAt: '2026-12-20T19:20:00.000Z', repliedAt: '2026-12-20T19:20:00.000Z' };
  let env = props({ wishes: [accepted], drafts: { [base.id]: { reply: '我改成这样写。', url: 'https://github.com/alice/books/blob/main/wind.txt' } } });
  let tree = expand(exports.WishPanel(env.props));
  assert.match(textOf(tree), /已经收下/); assert.equal(nodes(tree, n => n.type === 'textarea')[0].props.value, '我改成这样写。');
  assert.equal(nodes(tree, n => n.type === 'input' && n.props.type === 'url')[0].props.value, 'https://github.com/alice/books/blob/main/wind.txt');
  assert.equal(button(tree, '已先收下').props.disabled, true); assert.equal(button(tree, '这次先不找').props.disabled, false);
  button(tree, '这次先不找').props.onClick(); assert.deepEqual(env.calls.at(-1), ['reply', base.id, 'deferred']);

  const deferred = { ...base, status: 'deferred', ownerReply: '这次先不找了。' };
  tree = expand(exports.WishPanel(props({ wishes: [deferred] }).props));
  assert.match(textOf(tree), /这次先放着/); assert.equal(button(tree, '已标为先放着').props.disabled, true); assert.equal(button(tree, '先收下').props.disabled, false); assert.equal(nodes(tree, n => n.type === 'textarea')[0].props.value, '这次先不找了。');

  const downloading = { ...base, status: 'accepted', delivery: { kind: 'github-txt', state: 'downloading', url: 'https://github.com/alice/books/blob/main/wind.txt' } };
  env = props({ wishes: [downloading] }); tree = expand(exports.WishPanel(env.props));
  assert.match(textOf(tree), /正在下载并校验…/); assert.equal(button(tree, '正在下载并校验…').props.disabled, true);
  assert.equal(button(tree, '已先收下').props.disabled, true); assert.equal(button(tree, '这次先不找').props.disabled, true); assert.equal(button(tree, '选择本机 TXT 附上…').props.disabled, true);
  const input = nodes(tree, n => n.type === 'input' && n.props.type === 'url')[0]; assert.equal(input.props.disabled, true); assert.equal(input.props.value, 'https://github.com/alice/books/blob/main/wind.txt');
  assert.equal(nodes(tree, n => n.type === 'textarea')[0].props.disabled, false, '下载中主人仍可写留言');
  assert.equal(button(tree, '附上并加入书柜'), undefined, '下载态按钮改为进行中，不能重复点');

  const failed = { ...base, status: 'accepted', ownerReply: '再核对一下。', delivery: { kind: 'github-txt', state: 'failed', error: 'GitHub 返回了 HTTP 502，过一会儿再试。', url: 'https://github.com/alice/books/blob/main/wind.txt' } };
  tree = expand(exports.WishPanel(props({ wishes: [failed] }).props));
  assert.match(textOf(tree), /已经收下/); assert.match(textOf(tree), /上次没附成：GitHub 返回了 HTTP 502，过一会儿再试。 心愿和留言还在，可以改好链接再试。/);
  assert.equal(button(tree, '附上并加入书柜').props.disabled, false); assert.equal(nodes(tree, n => n.type === 'input' && n.props.type === 'url')[0].props.value, 'https://github.com/alice/books/blob/main/wind.txt');
  assert.equal(nodes(tree, n => n.type === 'textarea')[0].props.value, '再核对一下。');
});

test('实现后的卡锁定：只留留言编辑，不出现收下/先不找/附书；附书暂不在架有提示。', async () => {
  const { exports } = await loadClient();
  const fulfilled = { ...base, status: 'fulfilled', ownerReply: '找到了，读读看。', closedAt: '2026-12-20T19:30:00.000Z', attached: { kind: 'local-txt', bookTitle: '刚好能读的版本', bookId: 'local-txt:abc', chars: 618, bytes: 1748, fileName: '刚好能读的版本.txt' }, bookAvailable: true };
  const env = props({ wishes: [fulfilled] });
  let tree = expand(exports.WishPanel(env.props)); let copy = textOf(tree);
  assert.match(copy, /已实现/); assert.match(copy, /已实现并入架：《刚好能读的版本》/); assert.match(copy, /本机 TXT · 618 字/); assert.match(copy, /你留给她的话 · 已实现后仍可修改/);
  assert.deepEqual(nodes(tree, n => n.type === 'button').map(textOf), ['保存回复']); assert.equal(nodes(tree, n => n.type === 'input' || n.props.type === 'url').length, 0);
  assert.equal(nodes(tree, n => n.type === 'textarea')[0].props.value, '找到了，读读看。'); button(tree, '保存回复').props.onClick(); assert.deepEqual(env.calls.at(-1), ['reply', fulfilled.id, null]);
  tree = expand(exports.WishPanel(props({ wishes: [{ ...fulfilled, bookAvailable: false }] }).props)); copy = textOf(tree);
  assert.match(copy, /这本书现在不在书架，可能被移进了回收站；心愿仍保留为已实现，恢复那本书后她就能接着读。/);
  const github = { ...fulfilled, attached: { ...fulfilled.attached, kind: 'github-txt', bookTitle: '公开版本', chars: 1088 } };
  copy = textOf(expand(exports.WishPanel(props({ wishes: [github] }).props)));
  assert.match(copy, /公开 GitHub 单文件 TXT · 1,088 字/);
});

test('撤愿灰卡只读：不再有待办编辑或附书，仍能看旧留言；主人可清空且忙碌时防重复', async () => {
  const { exports } = await loadClient();
  const older = { ...base, id: 'wish-00000000-0000-4000-8000-000000000002', title: '早先撤回的', status: 'withdrawn', closedAt: '2026-12-20T19:20:00.000Z', ownerReply: null };
  const newer = { ...base, title: '后来撤回的', status: 'withdrawn', closedAt: '2026-12-20T19:25:00.000Z', ownerReply: '当时没找到。' };
  let env = props({ wishes: [older, newer] }); let tree = expand(exports.WishPanel(env.props)); let copy = textOf(tree);
  assert.match(copy, /已撤愿的灰卡 · 2 张（只读，最多保留最近 10 张）/); assert.match(copy, /0 张还在等回应 · 0 张已实现/);
  const archive = nodes(tree, n => n.type === 'details')[0]; assert.ok(archive);
  const cards = nodes(archive, n => n.type === 'article'); assert.deepEqual(cards.map(card => card.props['data-wish-id']), [newer.id, older.id], '最近撤回的排前面');
  assert.match(textOf(cards[0]), /她已撤回/); assert.match(textOf(cards[0]), /你当时留给她的话 · 只读当时没找到。/); assert.match(textOf(cards[1]), /早先撤回的/);
  assert.equal(nodes(tree, n => ['textarea', 'input'].includes(n.type)).length, 0); assert.equal(nodes(tree, n => n.type === 'button').map(textOf).join(','), '清空撤愿记录');
  button(tree, '清空撤愿记录').props.onClick(); assert.deepEqual(env.calls.at(-1), ['clear']);
  tree = expand(exports.WishPanel(props({ wishes: [newer], busy: { 'wish-clear': true } }).props)); assert.equal(button(tree, '正在清空…').props.disabled, true);
});

test('主人确认清空灰卡：红色警告不可恢复、不动藏书费用，取消/确认/忙碌接线', async () => {
  const { exports } = await loadClient();
  const calls = [];
  const tree = exports.ConfirmDialog({ action: { kind: 'clear-wishes', count: 4 }, busy: false, onConfirm: () => calls.push('confirm'), onCancel: () => calls.push('cancel') });
  const dialog = nodes(tree, n => n.props.role === 'alertdialog')[0]; assert.equal(dialog.props['data-confirm-kind'], 'clear-wishes');
  const copy = textOf(tree); assert.match(copy, /清空这 4 张已撤愿的灰卡？/); assert.match(copy, /她撤回的心愿、你留过的回复和这些灰卡记录会真正删除，无法恢复/); assert.match(copy, /不会改动任何藏书、书签、阅读账或费用；她以后仍可以重新许愿/);
  assert.deepEqual(nodes(tree, n => n.type === 'button').map(textOf), ['先不清', '清空灰卡']); assert.equal(button(tree, '清空灰卡').props.className.includes('bk-btn-danger'), true);
  assert.equal(nodes(tree, n => n.props.className === 'bk-confirm-note')[0].props['data-danger'], 'true');
  button(tree, '先不清').props.onClick(); button(tree, '清空灰卡').props.onClick(); assert.deepEqual(calls, ['cancel', 'confirm']);
  const busyTree = exports.ConfirmDialog({ action: { kind: 'clear-wishes', count: 1 }, busy: true, onConfirm() { assert.fail('忙时不重复确认'); }, onCancel() { assert.fail('忙时不能取消'); } });
  assert.deepEqual(nodes(busyTree, n => n.type === 'button').map(n => n.props.disabled), [true, true]); assert.match(textOf(busyTree), /正在处理…/);
});

test('心愿附本机预览换说明与按钮但仍在本卡内；忙碌禁用；主人面板接线包含读取、回应、附本机/GitHub、清空灰卡', async () => {
  const { exports, code } = await loadClient();
  let env = props({ wishes: [base], importSelection: { wishId: base.id, title: '找到的版本', fileName: '找到的版本.txt', size: 2048, chars: 618, preview: '这是开头的正文。', truncated: false } });
  let tree = expand(exports.WishPanel(env.props)); let copy = textOf(tree);
  assert.match(copy, /附到她的心愿前看一眼 · 只在本机处理/); assert.match(copy, /找到的版本\.txt · 2\.0 KB · 618 字这是开头的正文。/); assert.match(copy, /确认附上并加入书架/); assert.match(copy, /取消/);
  button(tree, '确认附上并加入书架').props.onClick(); button(tree, '取消').props.onClick(); assert.deepEqual(env.calls.slice(-2), [['confirm-import'], ['cancel-import']]);
  tree = expand(exports.WishPanel({ ...env.props, busy: { import: true } })); assert.equal(textOf(nodes(tree, n => n.type === 'section' && n.props['data-for-wish'] === base.id)[0]), '附到她的心愿前看一眼 · 只在本机处理找到的版本找到的版本.txt · 2.0 KB · 618 字这是开头的正文。正在附上…取消'); assert.equal(button(tree, '正在附上…').props.disabled, true); assert.equal(button(tree, '取消').props.disabled, true);
  const plain = exports.ImportPreview({ selection: { title: '普通导入', fileName: '普通导入.txt', size: 10, chars: 5, preview: '正文' }, busy: false, onConfirm() {}, onCancel() {} });
  assert.match(textOf(plain), /加入书架前看一眼 · 只在本机处理/); assert.match(textOf(plain), /确认加入书架/);

  for (const marker of ["apiGet('wishes')", "'/respond'", "'/attach-github'", "'/attach-local?filename='", "apiPost('wishes/clear-withdrawn'", 'value: draftReply', "disabled: downloading", 'data-wish-group', 'chooseWishFile', 'respondWish', 'attachWishGithub', 'askClearWishes', 'bk-wish-archive']) assert.ok(code.includes(marker), marker);
  assert.ok(code.includes('.bk-wish-empty p{margin:5px auto 0;'), '空状态说明块必须保留左右自动边距，否则 max-width 520px 会把整段字挤到左边；标题和说明都应相对卡片居中');
});
