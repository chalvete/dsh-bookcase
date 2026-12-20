import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openBookcase, startOwnerApi, BookcaseBudget, budgetDay, isPeakPricing, priceBookcaseUsage, freshBudget } from '../lib/index.js';

const CODE = '给预算测试用的正文。她把书翻过一页，又读了一段。😀\n';
const LONG = (CODE + '窗外有风，书里的字慢慢往下走。\n').repeat(80);
const PROVIDER = 'deepseek-official';
const MODEL = 'deepseek-flash';
const OFFPEAK = new Date('2026-12-20T08:00:00.000Z');
const PEAK_MONDAY = new Date('2026-12-21T02:00:00.000Z');

async function rootDir(prefix) { return mkdtemp(path.join(os.tmpdir(), prefix)); }

function goodOutcome(input) {
  const evidence = input.passage.replace(/\s+/gu, ' ').trim().slice(0, 16);
  return {
    update: { event: '她把书翻过一页，继续往下读。', evidence: [evidence], thread: '她正在读书，书里的人继续往前走。', open: [], people: [] },
    meta: { provider: PROVIDER, model: MODEL, inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0 },
  };
}

async function fixture(analyst) {
  const root = await rootDir('dsh-bookcase-budget-');
  const libraryDir = path.join(root, 'library');
  const dataDir = path.join(root, 'data');
  await mkdir(libraryDir, { recursive: true });
  await writeFile(path.join(libraryDir, '预算测试书.txt'), LONG, 'utf8');
  let clock = new Date(OFFPEAK);
  const now = () => new Date(clock);
  let serial = 0;
  const app = await openBookcase({ libraryDir, dataDir, analyst, now, makeId: () => 'b-' + (++serial) });
  const book = (await app.owner.shelf()).books[0];
  return { root, libraryDir, dataDir, app, book, now, tick(ms = 1000) { clock = new Date(clock.getTime() + ms); return new Date(clock); }, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test('书柜预算计价：按北京峰谷与缓存分项估算，北京时间跨零点换日', () => {
  assert.equal(budgetDay(new Date('2026-12-20T15:59:59Z')), '2026-12-20');
  assert.equal(budgetDay(new Date('2026-12-20T16:00:00Z')), '2026-12-21');
  assert.equal(isPeakPricing(new Date('2026-12-21T00:59:00Z')), false);
  assert.equal(isPeakPricing(new Date('2026-12-21T01:00:00Z')), true);
  assert.equal(isPeakPricing(PEAK_MONDAY), true);
  assert.equal(isPeakPricing(new Date('2026-12-21T04:00:00Z')), false);
  assert.equal(isPeakPricing(OFFPEAK), false, '周日按低谷');
  const usage = { provider: PROVIDER, model: MODEL, inputTokens: 100000, cacheReadTokens: 200000, outputTokens: 50000 };
  const low = priceBookcaseUsage(PROVIDER, MODEL, usage, OFFPEAK).yuan;
  const high = priceBookcaseUsage(PROVIDER, MODEL, usage, PEAK_MONDAY).yuan;
  assert.ok(Math.abs(low - 0.304) < 1e-12, String(low));
  assert.ok(Math.abs(high - 0.608) < 1e-12, String(high));
  assert.equal(priceBookcaseUsage('ollama-local', 'qwen4', usage, OFFPEAK).yuan, 0);
  assert.equal(priceBookcaseUsage(PROVIDER, MODEL, { inputTokens: null, outputTokens: null }, OFFPEAK), null, '没回报用量不能假装零成本');
});

test('书柜预算账：成功与失败的用量都累加、持久化、每天额度可改可清空、跨日归零但保留设置', async () => {
  const root = await rootDir('dsh-bookcase-budget-file-');
  let clock = new Date(OFFPEAK);
  const file = path.join(root, 'bookcase-budget.json');
  const budget = await BookcaseBudget.open({ file, now: () => new Date(clock) });
  try {
    assert.deepEqual(budget.snapshot().today.yuan, 0);
    assert.equal(budget.snapshot().daily, null);
    await budget.setDaily(0.006);
    assert.equal(budget.snapshot().daily, 0.006);
    await budget.record({ at: clock, meta: { provider: PROVIDER, model: MODEL, inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0 }, failed: false });
    assert.ok(Math.abs(budget.snapshot().today.yuan - 0.0014) < 1e-12);
    assert.equal(budget.snapshot().today.okCalls, 1);
    await budget.record({ at: clock, meta: { provider: PROVIDER, model: MODEL, inputTokens: 2000, outputTokens: 900, cacheReadTokens: 0 }, failed: true });
    assert.ok(Math.abs(budget.snapshot().today.yuan - 0.007) < 1e-12, '截断/坏输出的计费也进预算');
    assert.deepEqual([budget.snapshot().today.calls, budget.snapshot().today.okCalls, budget.snapshot().today.failedCalls, budget.snapshot().today.unpricedCalls], [2, 1, 1, 0]);
    assert.deepEqual(budget.snapshot().today.recent.map(item => item.status), ['failed', 'ok']);
    await budget.record({ at: clock, meta: { provider: PROVIDER, model: MODEL }, failed: true });
    assert.equal(budget.snapshot().today.unpricedCalls, 1);
    assert.equal(budget.snapshot().today.recent[0].yuan, null);
    assert.equal(budget.isBlocked(), true, '估算额刚超过额度就应拦下一次');
    await assert.rejects(() => budget.setDaily(-1), /不小于 0/);
    await budget.close();

    const reopened = await BookcaseBudget.open({ file, now: () => new Date(clock) });
    assert.ok(Math.abs(reopened.snapshot().today.yuan - 0.007) < 1e-12);
    assert.equal(reopened.snapshot().daily, 0.006);
    assert.equal(reopened.isBlocked(), true);
    const stopped = reopened.exceeded();
    assert.equal(stopped.code, 'BUDGET_REACHED');
    assert.match(stopped.message, /预算已到线/);
    clock = PEAK_MONDAY;
    assert.equal(reopened.isBlocked(), false, '新的一天重新计算，额度设置保留');
    assert.equal(reopened.snapshot().today.calls, 0);
    await reopened.record({ at: clock, meta: { provider: PROVIDER, model: MODEL, inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0 } });
    assert.ok(Math.abs(reopened.snapshot().today.yuan - 0.0028) < 1e-12);
    await reopened.setDaily(null);
    const cleared = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(cleared.daily, null);
    assert.equal(cleared.day, '2026-12-21');
    await reopened.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('预算首次启用：只补种今天已经成功的书柜整理，金额来自原账真实 tokens，重启不重复算', async () => {
  const root = await rootDir('dsh-bookcase-budget-seed-');
  const file = path.join(root, 'bookcase-budget.json');
  const seedNotes = [
    { at: '2026-12-20T08:24:40.512Z', meta: { provider: PROVIDER, model: MODEL, inputTokens: 1263, outputTokens: 667, cacheReadTokens: 0 } },
    { at: '2026-12-20T08:31:30.183Z', meta: { provider: PROVIDER, model: MODEL, inputTokens: 1680, outputTokens: 333, cacheReadTokens: 0 } },
    { at: '2026-12-19T08:31:30.183Z', meta: { provider: PROVIDER, model: MODEL, inputTokens: 99999, outputTokens: 99999, cacheReadTokens: 0 } },
  ];
  try {
    const budget = await BookcaseBudget.open({ file, seedNotes, now: () => new Date(OFFPEAK) });
    assert.ok(Math.abs(budget.snapshot().today.yuan - 0.006943) < 1e-10, String(budget.snapshot().today.yuan));
    assert.equal(budget.snapshot().today.calls, 2);
    await budget.close();
    const again = await BookcaseBudget.open({ file, seedNotes, now: () => new Date(OFFPEAK) });
    assert.equal(again.snapshot().today.calls, 2, '文件已存在时不再重复补种');
    assert.ok(Math.abs(again.snapshot().today.yuan - 0.006943) < 1e-10);
    await again.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('预算到线真正拦住后台云端请求：先成功一次，到线后原文照读到下一段、待补 attempts 不涨；加额度后 resume 补上', async () => {
  const calls = [];
  const analyst = { provider: PROVIDER, model: MODEL, analyze: async input => { calls.push(input.passage); return goodOutcome(input); } };
  const fx = await fixture(analyst);
  try {
    assert.equal((await fx.app.owner.budgetStatus()).today.yuan, 0);
    const first = await fx.app.reader.readNext({ book: fx.book.id });
    await fx.app.continuity.waitForIdle();
    assert.equal(calls.length, 1);
    let status = await fx.app.owner.budgetStatus();
    assert.ok(Math.abs(status.today.yuan - 0.0014) < 1e-12);
    assert.equal(status.today.okCalls, 1);
    assert.equal(status.today.calls, 1);
    assert.equal(status.blocked, false);
    const before = fx.app.continuity.snapshot().books[fx.book.id];
    assert.equal(before.notes.length, 1);

    await fx.app.owner.setDailyBudget(status.today.yuan);
    fx.tick();
    const second = await fx.app.reader.readNext({ book: fx.book.id });
    await fx.app.continuity.waitForIdle();
    assert.equal(second.text.length > 0, true, '云端预算到线，原文仍然照常返回');
    assert.ok(second.progress.charsRead > first.progress.charsRead);
    assert.equal(calls.length, 1, '到线后一次后台调用也没发');
    status = await fx.app.owner.budgetStatus();
    assert.equal(status.blocked, true);
    assert.equal(status.today.calls, 1);
    let entry = fx.app.continuity.snapshot().books[fx.book.id];
    assert.equal(entry.ledger.analyzedThrough, before.ledger.analyzedThrough);
    assert.equal(entry.notes.length, 1);
    assert.equal(entry.pending.length, 1);
    assert.equal(entry.pending[0].attempts, 0, '预算停手不算失败尝试');
    assert.match(entry.pending[0].lastError, /预算已到线/);
    const bookmarkAtStop = (await fx.app.owner.shelf()).books[0].progress.charsRead;
    assert.equal(bookmarkAtStop, second.progress.charsRead);

    const resumed = await fx.app.reader.resumeReading({ book: fx.book.id });
    assert.match(resumed.continuity.lastError, /预算已到线/);
    assert.equal(calls.length, 1, 'resume 也不能绕过预算');
    assert.equal(fx.app.continuity.snapshot().books[fx.book.id].pending[0].attempts, 0);

    await fx.app.owner.setDailyBudget(1);
    fx.tick();
    const recovered = await fx.app.reader.resumeReading({ book: fx.book.id });
    assert.equal(calls.length, 2, '加额度后 resume 才发第二次');
    assert.equal(recovered.continuity.status, 'ready');
    entry = fx.app.continuity.snapshot().books[fx.book.id];
    assert.equal(entry.pending.length, 0);
    assert.equal(entry.notes.length, 2);
    assert.equal(entry.ledger.analyzedThrough, entry.notes[1].endOffset);
    assert.ok(entry.notes[1].endOffset > before.notes[0].endOffset);
    status = await fx.app.owner.budgetStatus();
    assert.equal(status.today.okCalls, 2);
    assert.ok(Math.abs(status.today.yuan - 0.0028) < 1e-12);
    assert.equal(status.blocked, false);
    assert.equal((await fx.app.owner.shelf()).books[0].progress.charsRead, bookmarkAtStop, 'resume 补账没有移动书签');
    await fx.app.close();
    const reopened = await openBookcase({ libraryDir: fx.libraryDir, dataDir: fx.dataDir, analyst, now: fx.now });
    assert.ok(Math.abs((await reopened.owner.budgetStatus()).today.yuan - 0.0028) < 1e-12, '重启后当天花费仍在');
    assert.equal((await reopened.owner.budgetStatus()).daily, 1);
    await reopened.close();
  } finally { await fx.app.close().catch(() => {}); await fx.cleanup(); }
});

test('失败/截断的云端请求也计费并挡预算，结果仍不采用、待补真实 attempts 增一', async () => {
  let calls = 0;
  const analyst = {
    provider: PROVIDER, model: MODEL,
    analyze: async () => {
      calls++;
      const error = new Error('云端阅读账没有完整输出（max-tokens），这次不采用');
      error.provider = PROVIDER;
      error.model = MODEL;
      error.usage = { inputTokens: 900, outputTokens: 120, cacheReadTokens: 0 };
      throw error;
    },
  };
  const fx = await fixture(analyst);
  try {
    await fx.app.reader.readNext({ book: fx.book.id });
    await fx.app.continuity.waitForIdle();
    assert.equal(calls, 1);
    let status = await fx.app.owner.budgetStatus();
    assert.equal(status.today.failedCalls, 1);
    assert.equal(status.today.okCalls, 0);
    assert.equal(status.today.calls, 1);
    assert.ok(Math.abs(status.today.yuan - 0.00138) < 1e-12, String(status.today.yuan));
    let entry = fx.app.continuity.snapshot().books[fx.book.id];
    assert.equal(entry.notes.length, 0);
    assert.equal(entry.pending[0].attempts, 1);
    assert.match(entry.pending[0].lastError, /max-tokens/);
    await fx.app.owner.setDailyBudget(status.today.yuan);
    fx.tick();
    await fx.app.reader.resumeReading({ book: fx.book.id });
    assert.equal(calls, 1, '失败用掉的额度一样会停住重试');
    entry = fx.app.continuity.snapshot().books[fx.book.id];
    assert.equal(entry.pending[0].attempts, 1);
    assert.match(entry.pending[0].lastError, /预算已到线/);
  } finally { await fx.app.close(); await fx.cleanup(); }
});

test('主人预算接口：读取今日花费、设置数字额度或留空不限，坏值不落盘，普通公网来源仍被拒', async () => {
  const calls = [];
  const analyst = { provider: PROVIDER, model: MODEL, analyze: async input => { calls.push(input); return goodOutcome(input); } };
  const fx = await fixture(analyst);
  const api = await startOwnerApi(fx.app);
  try {
    const base = `${api.url}/api/bookcase`;
    const get = async () => { const response = await fetch(`${base}/budget`); return { status: response.status, json: await response.json() }; };
    const post = async (body, headers = {}) => { const response = await fetch(`${base}/budget`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: response.status, json: await response.json() }; };
    let r = await get();
    assert.equal(r.status, 200);
    assert.equal(r.json.data.currency, 'CNY');
    assert.equal(r.json.data.timeZone, 'Asia/Shanghai');
    assert.equal(r.json.data.daily, null);
    assert.equal(r.json.data.today.calls, 0);
    assert.equal(r.json.data.today.yuan, 0);
    r = await post({ daily: 1.25 });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.daily, 1.25);
    r = await get();
    assert.equal(r.json.data.daily, 1.25);
    for (const bad of [-0.01, '5', null, undefined, true]) {
      if (bad === null) continue; // null 是合法的“不限额”，单独测
      r = await post({ daily: bad });
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.json.ok, false);
    }
    r = await post({ daily: null });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.daily, null);
    r = await post({ daily: 2 }, { Origin: 'https://evil.example' });
    assert.equal(r.status, 403);
    assert.equal((await get()).json.data.daily, null);

    await fx.app.reader.readNext({ book: fx.book.id });
    await fx.app.continuity.waitForIdle();
    const bookmark = (await fx.app.owner.shelf()).books[0].progress.charsRead;
    r = await get();
    assert.equal(r.json.data.today.okCalls, 1);
    assert.ok(Math.abs(r.json.data.today.yuan - 0.0014) < 1e-12);
    assert.equal(r.json.data.today.recent.length, 1);
    assert.equal(r.json.data.today.recent[0].status, 'ok');
    assert.equal(calls.length, 1);
    // 主人看预算和改额度不算云端整理请求，也不会移动书签。
    r = await post({ daily: 3 });
    assert.equal(r.status, 200);
    assert.equal((await get()).json.data.today.calls, 1);
    assert.equal((await fx.app.owner.shelf()).books[0].progress.charsRead, bookmark);
    assert.equal(calls.length, 1);
  } finally { await api.close(); await fx.app.close(); await fx.cleanup(); }
});
