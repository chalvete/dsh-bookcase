import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBookcase, startBookcaseUi, PAGE_PREFIX } from '../lib/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, '..', 'public');

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-page-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  const long = ('夜里灯下，她翻过一页书。\n' + '风从窗缝里钻进来。'.repeat(50) + '\n').repeat(20);
  await writeFile(path.join(libraryDir, '《测试书》（样卷） 上.txt'), long, 'utf8');
  await writeFile(path.join(libraryDir, '短书.txt'), '短短一本。', 'utf8');
  let serial = 0;
  const fetchImpl = async () => new Response('从 GitHub 公开文件下载的测试长书正文。', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  const app = await openBookcase({ libraryDir, dataDir, makeId: () => String(++serial), fetchImpl });
  return { root, libraryDir, dataDir, app, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('独立页面：静态资源由同一回环服务提供，带安全响应头，不依赖外部 CDN', async () => {
  const fx = await fixture();
  const ui = await startBookcaseUi(fx.app);
  try {
    let response = await fetch(`${ui.url}${PAGE_PREFIX}`, { redirect: 'manual' });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('location'), `${PAGE_PREFIX}/`);
    response = await fetch(`${ui.url}${PAGE_PREFIX}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'self' http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), null, '独立页面要能嵌进本机 DSH 左栏的薄适配层，不能用 X-Frame-Options 挡本机宿主');
    const html = await response.text();
    assert.ok(html.includes('<title>书柜 · 私人书架</title>'));
    assert.ok(html.includes('推荐收件箱'));
    assert.ok(html.includes('/bookcase/assets/style.css'));
    assert.ok(html.includes('/bookcase/assets/app.js'));
    assert.equal(/<script(?![^>]*\bsrc=)/i.test(html), false, '页面不应有内联脚本');
    assert.equal(/https?:\/\//i.test(html), false, '页面本身不引外部资源');

    response = await fetch(`${ui.url}/bookcase/assets/style.css`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/css/);
    assert.ok((await response.text()).length > 10000);
    response = await fetch(`${ui.url}/bookcase/assets/app.js`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/javascript/);
    assert.ok((await response.text()).length > 8000);
    response = await fetch(`${ui.url}/bookcase/assets/favicon.svg`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/svg+xml; charset=utf-8');

    response = await fetch(`${ui.url}/bookcase/assets/style.css`, { method: 'HEAD' });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '');
    assert.ok(Number(response.headers.get('content-length')) > 10000);
  } finally { await ui.close(); await fx.cleanup(); }
});

test('页面脚本拿到的 id 都在 HTML 里；页面与 API 同源，审批和读书开关能走完整链路', async () => {
  const fx = await fixture();
  const ui = await startBookcaseUi(fx.app);
  try {
    const html = await readFile(path.join(publicDir, 'index.html'), 'utf8');
    const js = await readFile(path.join(publicDir, 'assets', 'app.js'), 'utf8');
    const ids = [...js.matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1]);
    assert.ok(ids.length >= 8);
    for (const id of ids) assert.ok(html.includes(`id="${id}"`), `HTML 缺少 id=${id}`);
    assert.ok(html.includes('class="reading-card"'), '脚本要找的 reading-card 容器存在');

    let response = await fetch(`${ui.url}/api/bookcase/shelf`);
    assert.equal(response.status, 200);
    let payload = await response.json();
    assert.equal(payload.data.books.length, 2);
    assert.equal(payload.data.books.find(book => book.title === '短书').status, 'unread');

    // 演示真实页面会拿到的两类书：一本读了一段，一本还没翻；然后一条等她表态的推荐。
    await fx.app.reader.readNext({ book: '测试书上' });
    await fx.app.reader.readNext();
    const rec1 = await fx.app.reader.recordRecommendation({
      title: 'GitHub 上的长书', url: 'https://github.com/example/library/blob/main/novel.txt',
      note: '你应该会喜欢里面的江湖故事。',
    });
    await fx.app.reader.respondRecommendation(rec1.id, true);
    const rec2 = await fx.app.reader.recordRecommendation({ title: '还没回复的那本' });
    response = await fetch(`${ui.url}/api/bookcase/shelf`);
    payload = await response.json();
    const upper = payload.data.books.find(book => book.title.includes('上'));
    assert.ok(upper.progress.charsRead > 0);
    assert.equal(payload.data.currentBookId, upper.id);
    response = await fetch(`${ui.url}/api/bookcase/recommendations`);
    payload = await response.json();
    assert.deepEqual(payload.data.map(r => r.status), ['interested', 'awaiting_response']);

    response = await fetch(`${ui.url}/api/bookcase/recommendations/${rec1.id}/approve`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ui.url }, body: '{}',
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), ui.url);
    payload = await response.json();
    assert.equal(payload.data.status, 'approved');
    assert.equal(payload.data.delivery.state, 'installed');
    assert.equal((await fx.app.owner.shelf()).books.some(book => book.title === 'novel'), true);
    response = await fetch(`${ui.url}/api/bookcase/reading-enabled`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }),
    });
    assert.equal(response.status, 200);
    assert.equal((await fx.app.owner.shelf()).enabled, false);
    assert.equal((await fx.app.owner.recommendations()).find(r => r.id === rec2.id).status, 'awaiting_response');
  } finally { await ui.close(); await fx.cleanup(); }
});

test('页面服务：不泄露目录外文件，不给未知路径或写方法开门', async () => {
  const fx = await fixture();
  const ui = await startBookcaseUi(fx.app);
  try {
    for (const leaf of ['package.json', 'assets/missing.css', '../package.json', 'assets/%2e%2e/%2e%2e/package.json', 'assets/']) {
      const response = await fetch(`${ui.url}/bookcase/${leaf}`);
      assert.ok([404, 400].includes(response.status), `${leaf} 应为 404/400，实际 ${response.status}`);
      const text = await response.text();
      assert.equal(text.includes('"name": "dsh-bookcase"'), false);
    }
    let response = await fetch(`${ui.url}/bookcase/`, { method: 'POST', body: 'x' });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET, HEAD');
    assert.equal(response.headers.get('content-security-policy'), null);
    response = await fetch(`${ui.url}/`);
    assert.equal(response.status, 404);
  } finally { await ui.close(); await fx.cleanup(); }
});
