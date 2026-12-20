/**
 * 书柜自己的云端整理预算。只记本插件发出去的 ctx.llm.stream 请求，
 * 不把正常聊天或主人翻原文算进来。价格按内置的 DeepSeek 估算表计算，不是供应商账单。
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BudgetExceededError, ValidationError } from './errors.js';

const FLASH = { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] };
const PRO = { hit: [0.15, 0.3], miss: [4.5, 9], out: [13.5, 27] };
const PRICES = [['deepseek-v4-pro', PRO], ['deepseek-flash', FLASH], ['deepseek-v4-flash', FLASH]];
const PEAK_HOURS = [[9, 12], [14, 18]];
// 2026 年法定节假日估算表；周末本身按低谷，其他年份未内置节假日。
const HOLIDAYS = new Set([
  '2026-01-01', '2026-01-02', '2026-01-03',
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06',
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  '2026-06-19', '2026-06-20', '2026-06-21',
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07',
]);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const dateOf = at => at instanceof Date ? at : new Date(at);

export function budgetDay(at = new Date()) {
  const time = dateOf(at).getTime();
  if (!Number.isFinite(time)) throw new TypeError('预算时间无效');
  return new Date(time + 8 * 3_600_000).toISOString().slice(0, 10);
}

export function isPeakPricing(at = new Date()) {
  const beijing = new Date(dateOf(at).getTime() + 8 * 3_600_000);
  const day = beijing.getUTCDay();
  if (day === 0 || day === 6 || HOLIDAYS.has(beijing.toISOString().slice(0, 10))) return false;
  const hour = beijing.getUTCHours();
  return PEAK_HOURS.some(([from, to]) => hour >= from && hour < to);
}

const count = value => Number.isFinite(value) && value >= 0 ? value : 0;

/** 与宿主实际回报的 usage 对账；未回报的调用记 unpriced，不假装只花零元。 */
export function priceBookcaseUsage(provider, model, meta, at = new Date()) {
  const hasUsage = meta && ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'].some(key => Number.isFinite(meta[key]));
  if (!hasUsage) return null;
  const id = String(model ?? '').toLowerCase();
  const isLocal = Boolean(provider && /^(ollama|local|vllm|lmstudio|llama\.?cpp)/i.test(String(provider).trim()));
  const price = PRICES.find(([name]) => id.includes(name))?.[1] ?? (isLocal ? { hit: [0, 0], miss: [0, 0], out: [0, 0] } : FLASH);
  const index = isPeakPricing(at) ? 1 : 0;
  const hit = count(meta.cacheReadTokens);
  const miss = count(meta.inputTokens);
  const write = count(meta.cacheWriteTokens);
  const out = count(meta.outputTokens);
  return {
    yuan: (hit * price.hit[index] + (miss + write) * price.miss[index] + out * price.out[index]) / 1e6,
    tokens: { inputTokens: miss, outputTokens: out, cacheReadTokens: hit, cacheWriteTokens: write },
  };
}

export function freshBudget(at = new Date()) {
  return {
    schemaVersion: 1,
    daily: null,
    day: budgetDay(at),
    yuan: 0,
    calls: 0,
    okCalls: 0,
    failedCalls: 0,
    unpricedCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    recent: [],
  };
}

const isCount = value => Number.isInteger(value) && value >= 0;

export function validateBudget(state) {
  if (!isRecord(state) || state.schemaVersion !== 1) throw new Error('预算账版本不对或根结构不是对象');
  if (state.daily !== null && (!Number.isFinite(state.daily) || state.daily < 0)) throw new Error('预算账的每天额度无效');
  if (typeof state.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(state.day)) throw new Error('预算账的日期无效');
  if (!Number.isFinite(state.yuan) || state.yuan < 0) throw new Error('预算账的金额无效');
  for (const key of ['calls', 'okCalls', 'failedCalls', 'unpricedCalls', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) {
    if (!isCount(state[key])) throw new Error(`预算账的 ${key} 无效`);
  }
  if (!Array.isArray(state.recent) || state.recent.length > 24) throw new Error('预算账的最近请求列表无效');
  for (const item of state.recent) {
    if (!isRecord(item) || typeof item.at !== 'string' || !['ok', 'failed'].includes(item.status)
      || !(item.yuan === null || (Number.isFinite(item.yuan) && item.yuan >= 0))) throw new Error('预算账里有坏的请求记录');
  }
  return state;
}

function rollDay(state, at) {
  const day = budgetDay(at);
  if (state.day === day) return state;
  return { ...freshBudget(at), daily: state.daily };
}

function withRecord(previous, { meta = null, at = new Date(), failed = false }) {
  const when = dateOf(at);
  const state = structuredClone(rollDay(previous, when));
  const priced = priceBookcaseUsage(meta?.provider, meta?.model, meta, when);
  const yuan = priced?.yuan ?? 0;
  state.yuan += yuan;
  state.calls += 1;
  if (failed) state.failedCalls += 1;
  else state.okCalls += 1;
  if (!priced) state.unpricedCalls += 1;
  const tokens = priced?.tokens ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']) state[key] += tokens[key];
  state.recent = [...state.recent, {
    at: when.toISOString(), status: failed ? 'failed' : 'ok', yuan: priced ? yuan : null,
    provider: meta?.provider ?? null, model: meta?.model ?? null, ...tokens,
  }].slice(-20);
  return state;
}

export class BookcaseBudget {
  constructor({ file, state, now = () => new Date(), safeMode = false, warning = null }) {
    if (typeof file !== 'string' || !file.trim()) throw new TypeError('预算账文件路径不能为空');
    this.file = path.resolve(file);
    this.state = structuredClone(validateBudget(state));
    this.now = now;
    this.safeMode = safeMode;
    this.warning = warning;
    this.tail = Promise.resolve();
  }

  static async open({ file, now = () => new Date(), seedNotes = [] }) {
    const at = dateOf(now());
    let state;
    let missing = false;
    try {
      const raw = await readFile(file, 'utf8');
      let parsed;
      try { parsed = JSON.parse(raw); } catch { throw new Error('预算账不是有效 JSON'); }
      state = structuredClone(validateBudget(parsed));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      missing = true;
      state = freshBudget(at);
      // 第一次启用预算面板时，把今天已经成功的书柜整理按账本里留下的真实用量补进来；只做一次。
      const seeded = [...seedNotes].filter(note => note?.meta && note?.at).sort((a, b) => String(a.at).localeCompare(String(b.at)));
      for (const note of seeded) {
        const when = new Date(note.at);
        if (!Number.isFinite(when.getTime()) || budgetDay(when) !== budgetDay(at)) continue;
        state = withRecord(state, { meta: note.meta, at: when });
      }
    }
    const budget = new BookcaseBudget({ file, state, now });
    if (missing && state.calls > 0) await budget._save(state);
    return budget;
  }

  _queued(task) {
    const result = this.tail.then(task);
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  async _save(state) {
    await mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
      await rename(tmp, this.file);
    } catch (error) {
      await unlink(tmp).catch(() => {});
      throw error;
    }
  }

  _today(at = this.now()) {
    const current = rollDay(this.state, at);
    return { ...current, daily: this.state.daily };
  }

  snapshot() {
    let at;
    try { at = this.now(); } catch { at = new Date(); }
    const day = dateOf(at);
    const today = this._today(day);
    const blocked = this.safeMode || (today.daily !== null && today.yuan >= today.daily);
    return {
      available: !this.safeMode,
      ...(this.warning ? { warning: this.warning } : {}),
      currency: 'CNY', timeZone: 'Asia/Shanghai', daily: today.daily,
      blocked,
      today: {
        day: today.day, yuan: today.yuan, calls: today.calls, okCalls: today.okCalls, failedCalls: today.failedCalls,
        unpricedCalls: today.unpricedCalls, inputTokens: today.inputTokens, outputTokens: today.outputTokens,
        cacheReadTokens: today.cacheReadTokens, cacheWriteTokens: today.cacheWriteTokens,
        recent: [...today.recent].reverse(),
      },
    };
  }

  isBlocked(at = this.now()) {
    if (this.safeMode) return true;
    const today = this._today(at);
    return today.daily !== null && today.yuan >= today.daily;
  }

  exceeded(at = this.now()) {
    const today = this._today(at);
    return new BudgetExceededError(today.yuan, today.daily ?? 0);
  }

  async setDaily(value) {
    if (value !== null && (!Number.isFinite(value) || value < 0)) throw new ValidationError('每天额度必须是不小于 0 的数字，或留空表示不限');
    return this._queued(async () => {
      if (this.safeMode) throw new Error('预算账文件读不了，为了不覆盖它，暂时不能保存额度。');
      const next = structuredClone(rollDay(this.state, this.now()));
      next.daily = value === null ? null : value;
      await this._save(next);
      this.state = next;
      return this.snapshot();
    });
  }

  /** 一次已经发出去的模型请求无论成功、截断还是坏 JSON，都把宿主回报的用量记入。 */
  async record({ meta = null, at = null, failed = false } = {}) {
    return this._queued(async () => {
      if (this.safeMode) return;
      const when = at ? dateOf(at) : dateOf(this.now());
      const next = withRecord(this.state, { meta, at: when, failed });
      if (!Number.isFinite(next.yuan)) return;
      try {
        await this._save(next);
        this.state = next;
      } catch (error) {
        // 内存先记住“已经花了”，本次进程后续仍会到线停手；只是磁盘没存成，面板上明示。
        this.state = next;
        this.warning = `预算账没能写入磁盘（${error?.message || error}）；本次运行仍按已花金额限制后续调用。`;
      }
    });
  }

  async close() { await this.tail; }
}
