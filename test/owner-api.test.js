import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openBookcase, startOwnerApi } from '../lib/index.js';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-bookcase-owner-'));
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  await writeFile(path.join(libraryDir, '主人接口测试.txt'), '给主人接口测试用的短书。', 'utf8');
  let serial = 0;
  const app = await openBookcase({ libraryDir, dataDir, makeId: () => String(++serial) });
  return { root, libraryDir, dataDir, app, cleanup: () => rm(root, { recursive: true, force: true }) };
}

async function request(base, leaf, options = {}) {
  const response = await fetch(`${base}/api/bookcase/${leaf}`, options);
  const text = await response.text();
  return { status: response.status, headers: response.headers, json: text ? JSON.parse(text) : null };
}

const post = (base, leaf, body, headers = {}) => request(base, leaf, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

test('主人接口：书架、开关、推荐审批都能用；读书工具没有批准权', async () => {
  const fx = await fixture();
  const api = await startOwnerApi(fx.app);
  try {
    assert.equal(api.url, `http://127.0.0.1:${api.port}`);
    let r = await request(api.url, 'health');
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.service, 'dsh-bookcase-owner');

    r = await request(api.url, 'shelf');
    assert.equal(r.status, 200);
    assert.equal(r.json.data.enabled, true);
    assert.equal(r.json.data.books.length, 1);
    assert.equal(r.json.data.books[0].title, '主人接口测试');

    r = await post(api.url, 'reading-enabled', { enabled: false });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.data, { enabled: false });
    assert.equal((await request(api.url, 'shelf')).json.data.enabled, false);
    r = await post(api.url, 'reading-enabled', { enabled: 'no' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'INVALID_INPUT');

    const rec = await fx.app.reader.recordRecommendation({ title: '书架上已有的书', book: '主人接口测试' });
    r = await post(api.url, `recommendations/${rec.id}/approve`, {});
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'INVALID_RECOMMENDATION_TRANSITION');
    await fx.app.reader.respondRecommendation(rec.id, true);
    r = await request(api.url, 'recommendations');
    assert.equal(r.status, 200);
    assert.equal(r.json.data[0].status, 'interested');
    r = await post(api.url, `recommendations/${rec.id}/approve`, {});
    assert.equal(r.status, 200);
    assert.equal(r.json.data.status, 'approved');
    assert.equal(r.json.data.history.at(-1).actor, 'owner');
    assert.equal(await fx.app.owner.isApprovedForReading(rec.id), true);

    r = await post(api.url, `recommendations/${rec.id}/revoke`, {});
    assert.equal(r.status, 200);
    assert.equal(r.json.data.status, 'revoked');
    assert.equal(await fx.app.owner.isApprovedForReading(rec.id), false);
    r = await post(api.url, `recommendations/${rec.id}/revoke`, {});
    assert.equal(r.status, 409);

    const declinedRec = await fx.app.reader.recordRecommendation({ title: '另一本' });
    r = await post(api.url, `recommendations/${declinedRec.id}/decline`, {});
    assert.equal(r.status, 200);
    assert.equal(r.json.data.status, 'declined');
    r = await post(api.url, 'recommendations/missing/approve', {});
    assert.equal(r.status, 404);
    assert.equal(r.json.error.code, 'RECOMMENDATION_NOT_FOUND');
  } finally { await api.close(); await fx.cleanup(); }
});

test('主人接口：只收 JSON，拒绝坏请求与越界路径，状态不被坏请求改动', async () => {
  const fx = await fixture();
  const api = await startOwnerApi(fx.app);
  try {
    let r = await request(api.url, 'shelf', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
    assert.equal(r.status, 415);
    r = await request(api.url, 'reading-enabled', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{broken' });
    assert.equal(r.status, 400);
    assert.equal(r.json.ok, false);
    r = await post(api.url, 'reading-enabled', { enabled: false }, { 'Content-Type': 'application/json; charset=utf-8' });
    assert.equal(r.status, 200);
    r = await request(api.url, 'does-not-exist');
    assert.equal(r.status, 404);
    r = await request(api.url, 'health', { method: 'DELETE' });
    assert.equal(r.status, 405);
    assert.equal(r.json.error.code, 'METHOD_NOT_ALLOWED');
    const malformed = await fetch(`${api.url}/api/bookcase/health`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[' });
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error.code, 'INVALID_INPUT');
    assert.equal((await fx.app.owner.shelf()).enabled, false);
  } finally { await api.close(); await fx.cleanup(); }
});

test('主人接口：允许本机回环与 Electron 本地来源，普通公网来源仍拒绝', async () => {
  const fx = await fixture();
  const api = await startOwnerApi(fx.app, { allowedOrigins: ['https://owner.example'] });
  try {
    let r = await request(api.url, 'shelf', { headers: { Origin: 'http://127.0.0.1:54915' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), 'http://127.0.0.1:54915');
    // DSH 桌面壳可能是 file:// 的不透明来源 "null"，也可能是 app/dsh 等自定义协议。
    for (const origin of ['null', 'file://', 'app://dsh', 'dsh-desktop://shell']) {
      r = await request(api.url, 'shelf', { headers: { Origin: origin } });
      assert.equal(r.status, 200, origin);
      assert.equal(r.headers.get('access-control-allow-origin'), origin);
    }
    for (const origin of ['https://evil.example', 'http://evil.example', 'https://owner.example.evil.test']) {
      r = await request(api.url, 'shelf', { headers: { Origin: origin } });
      assert.equal(r.status, 403, origin);
      assert.equal(r.json.error.code, 'ORIGIN_NOT_ALLOWED');
      assert.equal(r.headers.get('access-control-allow-origin'), null);
    }
    r = await request(api.url, 'shelf', { headers: { Origin: 'https://owner.example' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://owner.example');
    for (const origin of ['http://localhost:54915', 'null', 'app://dsh']) {
      const preflight = await request(api.url, 'reading-enabled', {
        method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
      });
      assert.equal(preflight.status, 204, origin);
      assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
      assert.match(preflight.headers.get('access-control-allow-headers'), /Content-Type/i);
    }
  } finally { await api.close(); await fx.cleanup(); }
});
