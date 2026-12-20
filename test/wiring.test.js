import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBookcaseRuntime, DEFAULT_PORT, inject as pluginInject, name as pluginName } from '../lib/runtime.js';
import { openBookcase } from '../lib/index.js';

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function fixture(seed = true) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-wiring-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  if (seed) {
    await mkdir(libraryDir, { recursive: true });
    await writeFile(path.join(libraryDir, '接线测试书.txt'), ('接线测试的正文段落。'.repeat(60) + '\n').repeat(10), 'utf8');
  }
  return { root, libraryDir, dataDir, cleanup: () => rm(root, { recursive: true, force: true }) };
}

function fakeCtx(llm = null) {
  const effects = [];
  const registered = [];
  const ctx = {
    ...(llm ? { llm } : {}),
    effect(fn, label) { effects.push({ fn, label }); return () => {}; },
    tools: {
      register(spec) {
        if (spec?.parameters?.type !== 'object' || !spec.parameters.properties || spec.output?.schema?.type !== 'string') {
          throw new Error('注册表收到未转换为 JSON Schema 的原始规格');
        }
        const entry = { spec };
        registered.push(entry);
        return () => { const index = registered.indexOf(entry); if (index >= 0) registered.splice(index, 1); };
      },
    },
  };
  return {
    ctx, effects, registered,
    start() { for (const item of effects) item.cleanup = item.fn(); },
    dispose() { for (const item of effects) if (typeof item.cleanup === 'function') item.cleanup(); },
  };
}

test('接线清单：独立包声明 DSH 入口、原生客户端、bundle patch；默认端口与客户端 API 一致', async () => {
  const pkg = JSON.parse(await readFile(path.join(pluginRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'dsh-bookcase');
  assert.equal(pkg.main, './lib/plugin.js');
  assert.equal(pkg.exports['.'], './lib/plugin.js');
  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pluginName, 'dsh-bookcase');
  assert.deepEqual(pluginInject, ['tools', 'llm']);
  assert.equal(DEFAULT_PORT, 16303);
  assert.ok(existsSync(path.join(pluginRoot, pkg.dsh.bundle.patch)));
  assert.ok(existsSync(path.join(pluginRoot, pkg.exports['./client'])));
  const patch = await readFile(path.join(pluginRoot, 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /id:\s*bookcase/);
  assert.match(patch, /name:\s*'dsh-bookcase'/);
  assert.match(patch, /has NOT been changed/);
  const runtime = createBookcaseRuntime({ libraryDir: 'x', dataDir: 'y', port: 0, logger: { warn() {} } });
  assert.equal(runtime.server, null, '只创建运行时不应启动任何服务');
  assert.equal(runtime.app, null);
  assert.equal(runtime.port, 0);
});

test('客户端原生面板：独立左栏「书柜」入口，直接渲染并调用书柜接口，不再用 iframe', async () => {
  const code = await readFile(path.join(pluginRoot, 'lib', 'client.js'), 'utf8');
  let definition;
  const sandbox = { window: { __ModuleLoader__: { load(d) { definition = d; } } } };
  vm.runInNewContext(code, sandbox, { filename: 'client.js' });
  assert.equal(definition.id, 'dsh-bookcase');
  const React = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}]; },
    useEffect() {}, useRef(initial) { return { current: initial }; },
  };
  const exports = definition.factory(name => { assert.equal(name, 'react'); return React; });
  assert.deepEqual(Array.from(exports.inject), ['slots']);
  assert.equal(exports.API_BASE, `http://127.0.0.1:${DEFAULT_PORT}/api/bookcase`);
  const slots = [];
  const ctx = { slots: { inject(name, fn) { assert.ok(['main', 'sidebar.panellist'].includes(name)); fn(); }, register(meta, component) { slots.push({ meta, component }); return () => {}; } } };
  exports.apply(ctx);
  assert.equal(slots.length, 2);
  const main = slots.find(s => s.meta.name === 'main');
  const nav = slots.find(s => s.meta.name === 'sidebar.panellist');
  assert.equal(main.meta.key, 'bookcase');
  assert.equal(main.component, exports.BookcasePanel);
  assert.equal(nav.meta.id, 'bookcase');
  assert.equal(nav.meta.label, '书柜');
  assert.equal(nav.meta.order, 31);
  const icon = nav.component({ size: 20 });
  assert.equal(icon.type, 'svg');
  assert.equal(icon.props.width, 20);

  const panel = main.component();
  assert.equal(panel.type, 'div');
  assert.equal(panel.props['data-bookcase-panel'], 'root');
  const types = [];
  const styles = [];
  function walk(node) {
    if (!node) return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (typeof node !== 'object') return;
    types.push(node.type);
    if (node.type === 'style') styles.push((node.children || []).join(''));
    (node.children || []).forEach(walk);
  }
  walk(panel);
  assert.equal(types.includes('iframe'), false, '真实 DSH 的 iframe 渲染不可靠，主面板必须原生渲染');
  assert.equal(types.includes('frame'), false);
  assert.ok(types.includes('style'));
  assert.ok(styles.join('').includes('.bk-root'));
  assert.ok(styles.join('').includes('.bk-rec'));
  assert.ok(styles.join('').includes('.bk-shelf'));
  assert.equal(JSON.stringify(panel).includes('127.0.0.1:16303'), false, '接口地址在组件里，不应残留 iframe 的页面地址');
});

test('回归：原始作者侧规格不能直接进注册表；注册失败时既不监听也不创建状态', async () => {
  const fx = await fixture();
  try {
    const mock = fakeCtx();
    const raw = (await import('../lib/reader-tool.js')).createReaderToolSpec({ reader: {} });
    assert.throws(() => mock.ctx.tools.register(raw), /注册表收到未转换/);

    mock.ctx.tools.register = () => { throw new Error('注册表拒绝这次工具定义'); };
    const warnings = [];
    const runtime = createBookcaseRuntime({ libraryDir: fx.libraryDir, dataDir: fx.dataDir, port: 0, logger: { warn(...args) { warnings.push(args.join(' ')); } } });
    runtime.apply(mock.ctx);
    assert.throws(() => mock.start(), /注册表拒绝这次工具定义/);
    await assert.rejects(runtime.waitForServer(), /工具没有完成注册/);
    assert.ok(warnings.some(line => line.includes('工具没能注册')));
    assert.equal(runtime.server, null);
    assert.equal(existsSync(fx.dataDir), false, '注册失败时不应先打开书柜或创建状态');
  } finally { await fx.cleanup(); }
});

test('运行时接线：转成标准 JSON Schema 后才注册工具；临时端口页面与审批接口可用，卸载会注销并关端口', async () => {
  const fx = await fixture();
  const warnings = [];
  const fetchImpl = async () => new Response('主人审批后从 GitHub 公开文件下来的正文。', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  const runtime = createBookcaseRuntime({ libraryDir: fx.libraryDir, dataDir: fx.dataDir, port: 0, fetchImpl, logger: { warn(...args) { warnings.push(args.join(' ')); } } });
  const mock = fakeCtx();
  try {
    assert.equal(existsSync(fx.dataDir), false);
    runtime.apply(mock.ctx);
    assert.equal(mock.effects.length, 1);
    assert.match(mock.effects[0].label, /dsh-bookcase/);
    mock.start(); // Cordis 会执行 effect 回调；回调里才注册工具并开始打开书柜。
    assert.equal(mock.registered.length, 1);
    assert.equal(mock.registered[0].spec.name, 'bookcase');
    assert.equal(mock.registered[0].spec.parameters.type, 'object');
    assert.equal(mock.registered[0].spec.parameters.properties.title.type, 'string');
    assert.equal(mock.registered[0].spec.parameters.properties.interested.type, 'boolean');
    const server = await runtime.waitForServer();
    assert.ok(server.port > 0);
    assert.equal(runtime.server, server);
    assert.ok(runtime.app);
    assert.equal(warnings.length, 0, warnings.join('\n'));

    const tool = mock.registered[0].spec;
    let answer = await tool.execute({ action: 'read', book: '接线测试书' });
    assert.match(answer, /接线测试的正文段落/);
    assert.match(answer, /累计已读/);
    const shelf = await fetch(`${server.url}/api/bookcase/shelf`).then(r => r.json());
    assert.ok(shelf.data.books[0].progress.charsRead > 0);
    const page = await fetch(`${server.url}/bookcase/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /书柜/);

    const rec = await tool.execute({ action: 'recommend', title: '运行时测试推荐', url: 'https://github.com/example/repo/blob/main/runtime-test.txt' });
    const recId = (await runtime.app.owner.recommendations())[0].id;
    assert.ok(recId.startsWith('rec-'));
    assert.ok(rec.includes(recId), '给她的回执里要带真实的推荐编号');
    assert.match(await tool.execute({ action: 'interest', id: recId, interested: true }), /感兴趣/);
    const approved = await fetch(`${server.url}/api/bookcase/recommendations/${encodeURIComponent(recId)}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }).then(r => r.json());
    assert.equal(approved.data.status, 'approved');
    assert.equal(approved.data.delivery.state, 'installed');
    assert.equal((await fetch(`${server.url}/api/bookcase/shelf`).then(r => r.json())).data.books.some(book => book.title === 'runtime-test'), true);
    assert.equal((await fetch(`${server.url}/api/bookcase/reading-enabled`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"enabled":false}',
    }).then(r => r.json())).data.enabled, false);
    assert.match(await tool.execute({ action: 'read' }), /读书现在关着/);

    mock.dispose();
    assert.equal(mock.registered.length, 0);
    assert.equal(runtime.server, null);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(server.server.listening, false, '卸载后回环端口应已关闭');
    await assert.rejects(fetch(`${server.url}/api/bookcase/health`));
    assert.equal(warnings.length, 0, warnings.join('\n'));

    const reopened = await openBookcase({ libraryDir: fx.libraryDir, dataDir: fx.dataDir });
    const after = await reopened.owner.shelf();
    assert.ok(after.books.find(book => book.title === '接线测试书').progress.charsRead > 0, '插件卸载不丢书签');
    assert.equal(after.enabled, false);
    assert.equal((await reopened.owner.recommendations())[0].status, 'approved');
  } finally { mock.dispose(); await fx.cleanup(); }
});

test('运行时接线：宿主交入的 llm.stream 真接到幕后阅读账队列，工具原文照常返回，主人接口可查账', async () => {
  const fx = await fixture();
  const calls = [];
  const llm = {
    stream(options) {
      calls.push(options);
      const input = JSON.parse(options.messages[0].content[0].text.slice(options.messages[0].content[0].text.indexOf('{')).trim());
      const quote = input.newPassage.trim().slice(0, 12);
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: JSON.stringify({
          event: '接线测试里读到了一段正文。', evidence: [quote], thread: '测试主线已经记下。', open: ['还要接着读。'],
          people: [{ name: '测试读者', note: '正在读这本书的人' }],
        }) };
        yield { type: 'usage', usage: { inputTokens: 88, outputTokens: 44 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    },
  };
  const warnings = [];
  const runtime = createBookcaseRuntime({ libraryDir: fx.libraryDir, dataDir: fx.dataDir, port: 0, logger: { warn(...args) { warnings.push(args.join(' ')); } } });
  const mock = fakeCtx(llm);
  try {
    runtime.apply(mock.ctx);
    mock.start();
    const server = await runtime.waitForServer();
    const tool = mock.registered[0].spec;
    const first = await tool.execute({ action: 'read', book: '接线测试书' });
    assert.match(first, /接线测试的正文段落/);
    assert.doesNotMatch(first, /阅读账暂时|没能排上|没配置好/);
    await runtime.app.continuity.waitForIdle();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].provider, 'deepseek-official');
    assert.equal(calls[0].model, 'deepseek-flash');
    assert.equal(calls[0].reasoningEffort, 'off');
    assert.equal(calls[0].maxTokens, 1800);
    assert.equal(warnings.length, 0, warnings.join('\n'));
    const memory = await fetch(`${server.url}/api/bookcase/reading-memory`).then(r => r.json());
    assert.equal(memory.ok, true);
    assert.equal(memory.data.available, true);
    const entry = Object.values(memory.data.books)[0];
    assert.equal(entry.ledger.thread, '测试主线已经记下。');
    assert.equal(entry.ledger.people[0].name, '测试读者');
    assert.equal(entry.pending.length, 0);
    assert.equal(entry.notes[0].meta.inputTokens, 88);
    const resumed = await tool.execute({ action: 'resume', book: '接线测试书' });
    assert.match(resumed, /测试主线已经记下/);
    assert.match(resumed, /书柜后台云端整理的理解账/);
    assert.equal(calls.length, 1, '查看接力不再调用云');
  } finally {
    mock.dispose();
    if (runtime.app) await runtime.app.close();
    await fx.cleanup();
  }
});

test('坏状态时接线不拖垮调用方：页面报错不监听，工具得到可读的失败话', async () => {
  const fx = await fixture(false);
  await mkdir(fx.dataDir, { recursive: true });
  await writeFile(path.join(fx.dataDir, 'bookcase-state.json'), '{broken', 'utf8');
  const warnings = [];
  const runtime = createBookcaseRuntime({ libraryDir: fx.libraryDir, dataDir: fx.dataDir, port: 0, logger: { warn(...args) { warnings.push(args.join(' ')); } } });
  const mock = fakeCtx();
  try {
    runtime.apply(mock.ctx);
    mock.start();
    await assert.rejects(runtime.waitForServer(), error => error.code === 'STATE_CORRUPT');
    assert.equal(runtime.server, null);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(warnings.some(line => line.includes('书柜没能打开')), '宿主日志应看到原因');
    const message = await mock.registered[0].spec.execute({ action: 'shelf' });
    assert.match(message, /书柜这次没办成/);
    assert.match(message, /状态文件读不了/);
    assert.equal(await readFile(path.join(fx.dataDir, 'bookcase-state.json'), 'utf8'), '{broken');
  } finally { mock.dispose(); await fx.cleanup(); }
});
