import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  openBookcase, startOwnerApi, inspectGitHubTextUrl, isGitHubTxtUrl, decodeTxtBytes,
  downloadGitHubTxt, MAX_BOOK_BYTES, ImportError, UnsupportedSourceError,
  ValidationError, InvalidTransitionError, RecommendationNotFoundError,
} from '../lib/index.js';

const code = error => error?.code;
const RAW = 'https://raw.githubusercontent.com/';
const textResponse = (body, headers = {}) => new Response(body, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', ...headers } });

async function fixture(files = {}, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-intake-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(path.join(libraryDir, name), content, 'utf8');
  let ticks = 0;
  const app = await openBookcase({ libraryDir, dataDir, now: () => new Date(Date.parse('2026-12-20T10:00:00.000Z') + ticks++ * 1000), ...options });
  return { root, libraryDir, dataDir, app, cleanup: async () => { await app.close().catch(() => {}); await rm(root, { recursive: true, force: true }); } };
}

async function recommendInterested(app, url, title = 'GitHub 新书') {
  const rec = await app.reader.recordRecommendation({ title, url, note: '主人说也许合你口味。' });
  const response = await app.reader.respondRecommendation(rec.id, true);
  assert.equal(response.status, 'interested');
  return rec;
}

test('GitHub 地址白名单：单个 blob/raw/原始 TXT 可识别，仓库首页、其他网站、编码路径穿越和伪主机都拒绝', () => {
  let got = inspectGitHubTextUrl('https://github.com/someone/books/blob/main/卷%20一/一本书.txt?raw=1#part');
  assert.equal(got.fileName, '一本书.txt');
  assert.equal(got.sourceUrl, 'https://github.com/someone/books/blob/main/%E5%8D%B7%20%E4%B8%80/%E4%B8%80%E6%9C%AC%E4%B9%A6.txt?raw=1#part');
  assert.equal(got.rawUrl, `${RAW}someone/books/main/${encodeURIComponent('卷 一')}/${encodeURIComponent('一本书.txt')}`);
  assert.equal(inspectGitHubTextUrl('https://github.com/someone/books/raw/refs/heads/main/book.TXT').rawUrl, `${RAW}someone/books/refs/heads/main/book.TXT`);
  assert.equal(inspectGitHubTextUrl(`${RAW}someone/books/feature/part/chapter.txt`).fileName, 'chapter.txt');
  assert.equal(isGitHubTxtUrl('https://github.com/someone/books/blob/main/book.txt'), true);
  for (const bad of [
    'http://github.com/someone/books/blob/main/book.txt',
    'https://user:pass@github.com/someone/books/blob/main/book.txt',
    'https://github.com:444/someone/books/blob/main/book.txt',
    'https://github.com/someone/books', 'https://github.com/someone/books/tree/main/books',
    'https://github.com/someone/books/blob/main/book.epub', 'https://github.com/someone/books/blob/main/.txt',
    'https://github.com/someone/books/issues/1', 'https://github.com/someone/books/releases/download/v1/book.txt',
    'https://github.com/someone/books/blob/main/bad%2Fname.txt', 'https://github.com/someone/books/blob/main/%2e%2e',
    'https://github.com.evil.example/someone/books/blob/main/book.txt',
    'https://raw.githubusercontent.com.evil.example/someone/books/main/book.txt',
    'https://raw.githubusercontent.com/someone/books/main.txt',
    'https://evil.example/?url=https://github.com/someone/books/blob/main/book.txt',
    'file:///C:/books/book.txt', 'not a url', '',
  ]) {
    assert.equal(isGitHubTxtUrl(bad), false, bad);
    assert.throws(() => inspectGitHubTextUrl(bad), UnsupportedSourceError, bad);
  }
});

test('TXT 准入：严格 UTF-8、去 BOM 规范换行、空/二进制/非文本编码/超限都拒绝', () => {
  const decoded = decodeTxtBytes(Buffer.from('\uFEFF第一回\r\n第二回\r第三回\n'));
  assert.equal(decoded.text, '第一回\n第二回\n第三回\n');
  assert.equal(decoded.originalBytes, Buffer.byteLength('\uFEFF第一回\r\n第二回\r第三回\n'));
  assert.equal(decodeTxtBytes(new Uint8Array(Buffer.from('数组字节'))).text, '数组字节');
  assert.equal(decodeTxtBytes(new Uint8Array([0x61, 0x62]).buffer).text, 'ab', 'ArrayBuffer 也收');
  for (const [bytes, pattern, options] of [
    [Buffer.alloc(0), /空的/],
    [Buffer.from(' \r\n\t'), /只有空白/],
    [Buffer.from([0xff, 0xfe, 0x61]), /不是有效的 UTF-8/],
    [Buffer.from('前\u0000后'), /二进制或控制字符/],
    [Buffer.from('123456789'), /上限/, { maxBytes: 4 }],
  ]) assert.throws(() => decodeTxtBytes(bytes, options), error => error instanceof ImportError && pattern.test(error.message));
  assert.equal(MAX_BOOK_BYTES, 32 * 1024 * 1024);
});

test('GitHub 下载器：只在同意时 GET 原文件，规范化文本，不跟外站跳转，错误/截断/LFS/HTML/超时都不返回半本书', async () => {
  const calls = [];
  const url = 'https://github.com/alice/stories/blob/main/%E4%B9%A6.txt';
  const result = await downloadGitHubTxt(url, { fetchImpl: async (target, options) => { calls.push({ target, options }); return textResponse(Buffer.from('\uFEFF甲\r\n乙\r\n')); } });
  assert.equal(result.text, '甲\n乙\n');
  assert.equal(result.fileName, '书.txt');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target, `${RAW}alice/stories/main/%E4%B9%A6.txt`);
  assert.equal(calls[0].options.redirect, 'manual');
  assert.equal(calls[0].options.method, 'GET');
  const headerNames = Object.keys(calls[0].options.headers).map(key => key.toLowerCase());
  assert.equal(headerNames.some(key => ['authorization', 'cookie', 'proxy-authorization'].includes(key)), false);

  await assert.rejects(downloadGitHubTxt(url, { fetchImpl: async () => new Response('<html>no</html>', { status: 200, headers: { 'content-type': 'text/html' } }) }), /不是普通 TXT/);
  await assert.rejects(downloadGitHubTxt(url, { fetchImpl: async () => textResponse('<!DOCTYPE html><title>login</title>') }), /网页而不是 TXT/);
  await assert.rejects(downloadGitHubTxt(url, { fetchImpl: async () => textResponse('version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 12345\n') }), /Git LFS 指针/);
  for (const [status, pattern] of [[404, /找不到/], [401, /找不到/], [403, /限流/], [429, /限流/], [500, /HTTP 500/]]) {
    await assert.rejects(downloadGitHubTxt(url, { fetchImpl: async () => new Response('oops', { status, headers: { 'content-type': 'text/plain' } }) }), pattern);
  }
  await assert.rejects(downloadGitHubTxt(url, { fetchImpl: async () => textResponse('123456789', { 'content-length': '9' }), maxBytes: 8 }), /上限/);
  assert.throws(() => inspectGitHubTextUrl('https://example.com/book.txt'), /只能从 github/);
  let fetched = 0;
  await assert.rejects(downloadGitHubTxt('https://example.com/book.txt', { fetchImpl: async () => { fetched++; return textResponse('wrong'); } }), UnsupportedSourceError);
  assert.equal(fetched, 0, '不合规来源连请求都不发');

  let redirected = [];
  const via = async (target, options) => {
    redirected.push(target);
    if (redirected.length === 1) return new Response(null, { status: 302, headers: { location: 'https://github.com/alice/stories/raw/main/book.txt' } });
    return textResponse('正文');
  };
  const followed = await downloadGitHubTxt('https://github.com/alice/stories/raw/main/book.txt', { fetchImpl: via });
  assert.equal(followed.text, '正文');
  assert.equal(redirected.length, 2);
  redirected = [];
  await assert.rejects(downloadGitHubTxt(url, { fetchImpl: async target => {
    redirected.push(target);
    return new Response(null, { status: 302, headers: { location: 'https://raw.githubusercontent.com.evil.example/x.txt' } });
  } }), /未允许的地址/);
  assert.equal(redirected.length, 1);
  await assert.rejects(downloadGitHubTxt(url, { fetchImpl: async target => {
    redirected.push(target);
    return new Response(null, { status: 302, headers: { location: target } });
  } }), /重定向次数太多/);
  assert.throws(() => inspectGitHubTextUrl('http://github.com/a/b/raw/main/x.txt'), /HTTPS/);
  await assert.rejects(downloadGitHubTxt(url, { fetchImpl: async () => { throw new TypeError('socket died'); } }), /下载中断/);
  await assert.rejects(downloadGitHubTxt(url, { timeoutMs: 25, fetchImpl: async (_target, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => { const error = new Error('aborted'); error.name = 'AbortError'; reject(error); }, { once: true });
  }) }), /超时/);
});

test('审批前零联网；一次同意后 GitHub TXT 下载入柜，原文能读、旧书签不动，模型/预算不记一分钱', async () => {
  const calls = [];
  const remote = '\uFEFF新书第一回\r\n她在书里遇见一阵风。\r\n第二段继续。\r\n';
  const fakeFetch = async (target, options) => { calls.push({ target, options }); return textResponse(Buffer.from(remote)); };
  const fx = await fixture({ '旧书.txt': '旧书正文。' }, { fetchImpl: fakeFetch });
  try {
    const rec = await recommendInterested(fx.app, 'https://github.com/alice/library/blob/main/%E6%96%B0%E4%B9%A6.txt', '她感兴趣的新书');
    assert.equal(calls.length, 0, '登记和她表态不联网');
    let listed = await fx.app.owner.recommendations();
    assert.equal(listed[0].transfer.supported, true);
    assert.equal(listed[0].transfer.fileName, '新书.txt');
    const beforeShelf = await fx.app.owner.shelf();
    assert.equal(beforeShelf.books.length, 1);
    assert.equal(beforeShelf.currentBookId, null);
    assert.equal((await fx.app.owner.budgetStatus()).today.calls, 0);

    const approved = await fx.app.owner.approveRecommendation(rec.id);
    assert.equal(calls.length, 1, '点一次同意才发一次 GET');
    assert.equal(approved.status, 'approved');
    assert.equal(approved.history.at(-1).actor, 'owner');
    assert.equal(approved.history.at(-1).action, 'owner_approve');
    assert.equal(approved.delivery.state, 'installed');
    assert.equal(approved.delivery.fileName, '新书.txt');
    assert.equal(approved.delivery.sourceUrl, 'https://github.com/alice/library/blob/main/%E6%96%B0%E4%B9%A6.txt');
    assert.equal(approved.delivery.rawUrl, `${RAW}alice/library/main/${encodeURIComponent('新书.txt')}`);
    assert.equal(approved.delivery.chars, [...'新书第一回\n她在书里遇见一阵风。\n第二段继续。\n'].length);
    assert.equal(await readFile(path.join(fx.libraryDir, '新书.txt'), 'utf8'), '新书第一回\n她在书里遇见一阵风。\n第二段继续。\n');
    assert.equal(await fx.app.owner.isApprovedForReading(rec.id), true);

    const shelf = await fx.app.owner.shelf();
    assert.equal(shelf.books.length, 2);
    const added = shelf.books.find(book => book.title === '新书');
    assert.equal(added.status, 'unread');
    assert.equal(added.progress.charsRead, 0);
    assert.equal(added.progress.totalChars > 0, true);
    assert.equal(shelf.currentBookId, null, '入柜不会擅自换掉她的当前书');
    assert.equal(await readFile(path.join(fx.libraryDir, '旧书.txt'), 'utf8'), '旧书正文。');
    assert.deepEqual(await fx.app.reader.listBooks().then(list => list.map(book => book.title)), ['新书', '旧书']);
    const read = await fx.app.reader.readNext({ book: '新书' });
    assert.match(read.text, /她在书里遇见一阵风/);
    assert.equal((await fx.app.owner.budgetStatus()).today.calls, 0, '下载和入柜不算书柜后台整理预算');
    assert.equal((await fx.app.owner.budgetStatus()).today.yuan, 0);
    await assert.rejects(fx.app.owner.revokeRecommendation(rec.id), error => error instanceof InvalidTransitionError && /已经.*加入本地书架/.test(error.message));
    assert.equal((await fx.app.owner.recommendations())[0].status, 'approved', '已入柜的记录不误撤回');
    assert.equal(await readFile(path.join(fx.libraryDir, '新书.txt'), 'utf8'), '新书第一回\n她在书里遇见一阵风。\n第二段继续。\n');
    await fx.app.owner.approveRecommendation(rec.id).then(() => assert.fail('不该重复审批'), error => error instanceof InvalidTransitionError);
    assert.equal(calls.length, 1, '重复点不会重复下载');
  } finally { await fx.cleanup(); }
});

test('GitHub 入柜失败：请求留在原文未入架、可重试；只认可读 TXT，不把 example.com 的推荐当成功', async () => {
  let calls = 0;
  const fakeFetch = async () => {
    calls++;
    if (calls === 1) return new Response('missing', { status: 404, headers: { 'content-type': 'text/plain' } });
    return textResponse('第二次拿到的完整正文。');
  };
  const fx = await fixture({}, { fetchImpl: fakeFetch });
  try {
    const rec = await recommendInterested(fx.app, `${RAW}alice/books/main/%E5%A4%87%E4%BB%BD.txt`);
    await assert.rejects(fx.app.owner.approveRecommendation(rec.id), error => error instanceof ImportError && error.code === 'IMPORT_FAILED' && /找不到/.test(error.message));
    let saved = (await fx.app.owner.recommendations())[0];
    assert.equal(saved.status, 'interested');
    assert.equal(saved.delivery.state, 'failed');
    assert.match(saved.delivery.error, /找不到/);
    assert.deepEqual(saved.history.slice(-2).map(item => item.action), ['github_download_started', 'github_download_failed']);
    assert.equal((await fx.app.owner.shelf()).books.length, 0);
    assert.deepEqual((await readdir(fx.libraryDir)).filter(name => name.endsWith('.tmp') || name.includes('bookcase-import')), []);
    assert.equal((await fx.app.owner.budgetStatus()).today.calls, 0);

    const retried = await fx.app.owner.approveRecommendation(rec.id);
    assert.equal(calls, 2);
    assert.equal(retried.status, 'approved');
    assert.equal(retried.delivery.fileName, '备份.txt', '第一次失败没留文件，重试只保存这一份');
    assert.equal((await fx.app.owner.shelf()).books.length, 1);
    assert.equal(await readFile(path.join(fx.libraryDir, '备份.txt'), 'utf8'), '第二次拿到的完整正文。');

    const badSite = await recommendInterested(fx.app, 'https://example.com/read/1');
    assert.equal((await fx.app.owner.recommendations()).find(item => item.id === badSite.id).transfer.supported, false);
    await assert.rejects(fx.app.owner.approveRecommendation(badSite.id), error => error instanceof UnsupportedSourceError && error.code === 'SOURCE_UNSUPPORTED');
    assert.equal(calls, 2, '不向 GitHub 以外的网站发请求');
    assert.equal((await fx.app.owner.recommendations()).find(item => item.id === badSite.id).status, 'interested');

    const repoOnly = await recommendInterested(fx.app, 'https://github.com/alice/books');
    await assert.rejects(fx.app.owner.approveRecommendation(repoOnly.id), /某一个 TXT 文件/);
    assert.equal(calls, 2);
    assert.equal((await fx.app.owner.shelf()).books.length, 1);
    // 失败不会改变她的表态；她还能改主意，主人也能拒绝。
    assert.equal((await fx.app.reader.respondRecommendation(badSite.id, false)).status, 'not_interested');
    assert.equal((await fx.app.owner.declineRecommendation(repoOnly.id)).status, 'declined');
    await assert.rejects(fx.app.owner.approveRecommendation('missing'), RecommendationNotFoundError);
  } finally { await fx.cleanup(); }
});

test('下载并发保护：同一请求只下一次；下载途中被拒绝，回来的文件也不入柜，不留临时半成品', async () => {
  let fetchCount = 0;
  let release;
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const fakeFetch = async (_target, { signal }) => {
    fetchCount++;
    markStarted();
    return new Promise((resolve, reject) => {
      release = () => resolve(textResponse('同意已经撤回，但下载后来才回来的正文。'));
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  const fx = await fixture({}, { fetchImpl: fakeFetch });
  try {
    const rec = await recommendInterested(fx.app, 'https://github.com/alice/books/blob/main/late.txt');
    const pending = fx.app.owner.approveRecommendation(rec.id);
    await started;
    assert.equal((await fx.app.owner.recommendations())[0].delivery.state, 'downloading');
    await assert.rejects(fx.app.owner.approveRecommendation(rec.id), error => error instanceof InvalidTransitionError && /正在下载/.test(error.message));
    assert.equal(fetchCount, 1, '第二次点击没有重复发下载');
    const declined = await fx.app.owner.declineRecommendation(rec.id);
    assert.equal(declined.status, 'declined');
    release();
    await assert.rejects(pending, error => error instanceof InvalidTransitionError && /状态已经变了/.test(error.message));
    assert.equal((await fx.app.owner.recommendations())[0].status, 'declined');
    assert.equal((await fx.app.owner.shelf()).books.length, 0, '撤回同意后迟到的下载不会入柜');
    assert.deepEqual(await readdir(fx.libraryDir), []);
  } finally { await fx.cleanup(); }
});

test('下载进程中断可在重启后重试，不会一直卡在正在下载；新书同名不覆盖，旧书保持原状', async () => {
  let fetchCount = 0;
  const fx = await fixture({ '同名.txt': '原本就在书柜里的同名书。' }, { fetchImpl: async () => { fetchCount++; return textResponse('GitHub 传来的另一本同名书。'); } });
  try {
    const rec = await recommendInterested(fx.app, 'https://github.com/alice/books/blob/main/%E5%90%8C%E5%90%8D.txt');
    await fx.app.close();
    const statePath = path.join(fx.dataDir, 'bookcase-state.json');
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    state.recommendations[0].delivery = { kind: 'github-txt', state: 'downloading', attemptId: 'old-crashed-attempt', startedAt: '2026-12-20T09:00:00.000Z' };
    await writeFile(statePath, JSON.stringify(state, null, 2));
    const reopened = await openBookcase({ libraryDir: fx.libraryDir, dataDir: fx.dataDir, fetchImpl: async () => { fetchCount++; return textResponse('GitHub 传来的另一本同名书。'); }, now: () => new Date('2026-12-20T10:01:00.000Z') });
    try {
      let saved = (await reopened.owner.recommendations())[0];
      assert.equal(saved.status, 'interested');
      assert.equal(saved.delivery.state, 'failed');
      assert.match(saved.delivery.error, /中断/);
      assert.equal(saved.history.at(-1).action, 'github_download_interrupted');
      const approved = await reopened.owner.approveRecommendation(rec.id);
      assert.equal(fetchCount, 1);
      assert.equal(approved.delivery.fileName, '同名 (2).txt');
      assert.equal(await readFile(path.join(fx.libraryDir, '同名.txt'), 'utf8'), '原本就在书柜里的同名书。');
      assert.equal(await readFile(path.join(fx.libraryDir, '同名 (2).txt'), 'utf8'), 'GitHub 传来的另一本同名书。');
      assert.equal((await reopened.owner.shelf()).books.length, 2);
    } finally { await reopened.close(); }
  } finally { await rm(fx.root, { recursive: true, force: true }); }
});

test('主人本机导入：规范化保存副本、预览元数据、同名追加不覆盖，坏编码/路径/非 TXT 不入柜，不调模型', async () => {
  const fx = await fixture({ '已有.txt': '已有正文' });
  try {
    assert.equal('importLocalTxt' in fx.app.reader, false);
    const bytes = Buffer.from('\uFEFF第一回\r\n第二回\r\n');
    const first = await fx.app.owner.importLocalTxt({ filename: '我 的 书.TXT', bytes });
    assert.equal(first.book.title, '我 的 书');
    assert.equal(first.book.format, 'text/plain; charset=utf-8');
    assert.equal(first.chars, 8);
    assert.equal(first.bytes, Buffer.byteLength('第一回\n第二回\n'));
    assert.equal(await readFile(path.join(fx.libraryDir, '我 的 书.txt'), 'utf8'), '第一回\n第二回\n');
    const second = await fx.app.owner.importLocalTxt({ filename: '我 的 书.txt', bytes: Buffer.from('第二份不同正文') });
    assert.equal(second.book.title, '我 的 书 (2)');
    assert.equal(await readFile(path.join(fx.libraryDir, '我 的 书.txt'), 'utf8'), '第一回\n第二回\n', '第一份不会被同名导入盖掉');
    assert.equal(await readFile(path.join(fx.libraryDir, '已有.txt'), 'utf8'), '已有正文');
    const shelf = await fx.app.owner.shelf();
    assert.equal(shelf.books.length, 3);
    assert.equal(shelf.currentBookId, null);
    assert.equal(shelf.books.find(book => book.title === '我 的 书').status, 'unread');
    for (const filename of ['../逃.txt', '目录/逃.txt', '目录\\逃.txt', 'x.md', '', 'bad\u0000.txt', 5]) {
      await assert.rejects(fx.app.owner.importLocalTxt({ filename, bytes: Buffer.from('正文') }), ValidationError, String(filename));
    }
    for (const invalid of [Buffer.alloc(0), Buffer.from([0xff, 0xfe]), Buffer.from('空\u0000字符'), Buffer.from(' \r\n ')]) {
      await assert.rejects(fx.app.owner.importLocalTxt({ filename: '坏文件.txt', bytes: invalid }), error => error instanceof ImportError && error.code === 'IMPORT_FAILED');
    }
    assert.equal(await readFile(path.join(fx.root, '逃.txt')).then(() => true, () => false), false);
    assert.equal((await fx.app.owner.shelf()).books.length, 3, '失败尝试没有新增坏书');
    assert.deepEqual((await readdir(fx.libraryDir)).filter(name => name.includes('bookcase-import') || name.endsWith('.tmp')), []);
    assert.equal((await fx.app.owner.budgetStatus()).today.calls, 0);
    assert.equal((await fx.app.owner.budgetStatus()).today.yuan, 0);
  } finally { await fx.cleanup(); }
});

test('主人 HTTP：二进制本机导入与 GitHub 审批走真接口，来源保护/类型/坏输入/失败重试都守得住', async () => {
  let downloads = 0;
  const fakeFetch = async () => {
    downloads++;
    if (downloads === 1) return new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain' } });
    return textResponse('通过 HTTP 审批下来的正文。');
  };
  const fx = await fixture({}, { fetchImpl: fakeFetch });
  const api = await startOwnerApi(fx.app);
  const base = `${api.url}/api/bookcase`;
  const postJson = async (leaf, body, headers = {}) => {
    const response = await fetch(`${base}/${leaf}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: response.status, json: await response.json() };
  };
  try {
    let response = await fetch(`${base}/import?filename=${encodeURIComponent('接口导入 文本.txt')}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.from('\uFEFF接口导入\r\n第二行\r\n') });
    let result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.data.book.title, '接口导入 文本');
    assert.equal(await readFile(path.join(fx.libraryDir, '接口导入 文本.txt'), 'utf8'), '接口导入\n第二行\n');
    response = await fetch(`${base}/import?filename=bad.txt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 415);
    assert.equal((await response.json()).error.code, 'BINARY_REQUIRED');
    for (const [query, type, body, status] of [
      ['', 'application/octet-stream', Buffer.from('x'), 400],
      ['?filename=..%2F%E9%80%83.txt', 'application/octet-stream', Buffer.from('x'), 400],
      ['?filename=x.md', 'application/octet-stream', Buffer.from('x'), 400],
      ['?filename=x.txt', 'application/octet-stream', Buffer.alloc(0), 422],
      ['?filename=x.txt', 'application/octet-stream', Buffer.from([0xff, 0xfe]), 422],
    ]) {
      response = await fetch(`${base}/import${query}`, { method: 'POST', headers: { 'Content-Type': type }, body });
      assert.equal(response.status, status, query);
      assert.equal((await response.json()).ok, false);
    }
    response = await fetch(`${base}/import?filename=evil.txt`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Origin: 'https://evil.example' }, body: Buffer.from('evil') });
    assert.equal(response.status, 403);
    assert.equal(await readFile(path.join(fx.root, '逃.txt')).then(() => true, () => false), false);

    const rec = await fx.app.reader.recordRecommendation({ title: 'HTTP 下来的一本', url: 'https://github.com/alice/books/blob/main/http.txt' });
    result = await postJson(`recommendations/${rec.id}/approve`, {});
    assert.equal(result.status, 409);
    await fx.app.reader.respondRecommendation(rec.id, true);
    result = await postJson(`recommendations/${rec.id}/approve`, {});
    assert.equal(result.status, 422);
    assert.equal(result.json.error.code, 'IMPORT_FAILED');
    assert.match(result.json.error.message, /HTTP 502/);
    assert.equal((await fx.app.owner.recommendations())[0].delivery.state, 'failed');
    result = await postJson(`recommendations/${rec.id}/approve`, {});
    assert.equal(result.status, 200);
    assert.equal(result.json.data.status, 'approved');
    assert.equal(result.json.data.delivery.state, 'installed');
    assert.equal(downloads, 2);
    assert.equal((await fx.app.owner.shelf()).books.some(book => book.title === 'http'), true);
    assert.equal((await fx.app.owner.budgetStatus()).today.calls, 0);
  } finally { await api.close(); await fx.cleanup(); }
});
