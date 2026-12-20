/**
 * 幕后阅读账的后台队列与增量合并。它只写自己的 reading-memory 状态文件；
 * 读书进度、书签与阅读开关仍由原核心独占。云端失败不丢待办、不伪装成功，也不退正文。
 */
import { randomUUID } from 'node:crypto';
import { ReadingMemoryStore, validateLedgerUpdate, validateReadingMemory, MAX_PEOPLE } from './reading-memory.js';
import { hashText, isCodePointBoundary } from './text.js';

export const DEFAULT_REENTRY_GAP_MS = 20 * 60 * 1000;
export const LEDGER_PREVIOUS_TAIL_CHARS = 320;

const clone = value => structuredClone(value);
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function stamp(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('时间源返回了无效时间');
  return date.toISOString();
}

function cleanError(error) {
  return String(error?.message || error || '阅读账没有记成功').replace(/\s+/gu, ' ').trim().slice(0, 320);
}

function safeMeta(meta, fallback) {
  if (!isRecord(meta)) return fallback ? { provider: fallback.provider, model: fallback.model } : null;
  const out = {};
  for (const key of ['provider', 'model']) if (typeof meta[key] === 'string') out[key] = meta[key].slice(0, 120);
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'reasoningTokens']) if (Number.isFinite(meta[key])) out[key] = meta[key];
  return out;
}

/** 取停点之前的最后若干字；只作阅读账联系代词的原文尾巴，不是摘要。 */
export function tailBefore(text, endOffset, maxChars) {
  if (!Number.isInteger(endOffset) || endOffset <= 0 || !Number.isInteger(maxChars) || maxChars <= 0) return '';
  const start = Math.max(0, endOffset - maxChars * 4);
  const all = [...text.slice(start, endOffset)];
  const chars = all.slice(-maxChars);
  return (start > 0 || all.length > maxChars ? '……' : '') + chars.join('');
}

export class ReadingContinuity {
  static async open({ dataDir, analyst, getSource, budget = null, now = () => new Date(), logger = console }) {
    if (!analyst || typeof analyst.analyze !== 'function') throw new TypeError('幕后阅读账需要一个可用的云端分析器');
    if (typeof getSource !== 'function') throw new TypeError('幕后阅读账需要只读取书函数');
    const store = new ReadingMemoryStore(dataDir);
    const state = validateReadingMemory(await store.load());
    return new ReadingContinuity({ store, state, analyst, getSource, budget, now, logger });
  }

  constructor({ store, state, analyst, getSource, now, logger, budget = null }) {
    this.store = store;
    this.state = state;
    this.analyst = analyst;
    this.budget = budget;
    this.getSource = getSource;
    this.now = now;
    this.logger = logger;
    this.tail = Promise.resolve();
    this.drainPromise = null;
    this.pendingKick = false;
    this.closed = false;
  }

  _exclusive(task) {
    const result = this.tail.then(task);
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  snapshot() { return clone(this.state); }

  /** 把一本书的阅读账和待办从活动队列拿走，交还给书柜回收站保管；不会让已发出的请求重新写回这本书。 */
  async detachBook(bookId) {
    await this.waitForIdle();
    return this._exclusive(async () => {
      const entry = this.state.books[bookId];
      if (!entry) return null;
      const next = clone(this.state);
      delete next.books[bookId];
      await this.store.save(next);
      this.state = next;
      return clone(entry);
    });
  }

  /** 恢复时原样放回活动阅读账；已有同一本的较新记忆就拒绝，不覆盖。 */
  async restoreBook(bookId, entry) {
    return this._exclusive(async () => {
      if (this.state.books[bookId]) throw new Error('这本书已经有一份活动中的伴读记忆，不能用回收站里的旧账覆盖');
      const next = clone(this.state);
      next.books[bookId] = clone(entry);
      validateReadingMemory(next);
      await this.store.save(next);
      this.state = next;
      return true;
    });
  }

  hasPending() {
    return Object.values(this.state.books).some(entry => entry.pending.length > 0);
  }

  async enqueue(job) {
    return this._exclusive(async () => {
      const next = clone(this.state);
      let entry = next.books[job.bookId];
      if (!entry || entry.version !== job.version) entry = next.books[job.bookId] = { version: job.version, ledger: null, notes: [], pending: [] };
      const duplicate = entry.pending.find(item => item.startOffset === job.startOffset && item.endOffset === job.endOffset && item.version === job.version && item.excerptHash === job.excerptHash);
      if (duplicate) return clone(duplicate);
      const item = {
        id: `ledger-${randomUUID()}`,
        bookId: job.bookId,
        startOffset: job.startOffset,
        endOffset: job.endOffset,
        version: job.version,
        excerptHash: job.excerptHash,
        at: job.at,
        attempts: 0,
        lastError: null,
      };
      entry.pending.push(item);
      await this.store.save(next);
      this.state = next;
      return clone(item);
    });
  }

  _nextJob() {
    const all = [];
    for (const [bookId, entry] of Object.entries(this.state.books)) {
      for (const job of entry.pending) all.push({ ...job, bookId });
    }
    all.sort((a, b) => String(a.at).localeCompare(String(b.at)) || a.id.localeCompare(b.id));
    return all[0] ?? null;
  }

  async _prepare(job) {
    const source = await this.getSource(job.bookId);
    if (!source || typeof source.text !== 'string') throw new Error('原书暂时取不到，阅读账留待下次补记');
    if (source.version !== job.version) throw new Error('原书版本变了，这份旧阅读账不能直接套到新原文上');
    if (!isCodePointBoundary(source.text, job.startOffset) || !isCodePointBoundary(source.text, job.endOffset) || job.startOffset >= job.endOffset) throw new Error('待整理段落的原文位置无效');
    const passage = source.text.slice(job.startOffset, job.endOffset);
    if (hashText(passage) !== job.excerptHash) throw new Error('待整理段落和原书对不上，阅读账没有记这一笔');
    const entry = this.state.books[job.bookId];
    const old = entry?.ledger ?? null;
    if (old && old.analyzedThrough !== job.startOffset) throw new Error('阅读账和这次新段的位置接不上，没有硬记');
    const oldView = old ? { thread: old.thread, open: old.open, people: old.people.map(({ name, note }) => ({ name, note })) } : null;
    return { title: source.title, ledger: oldView, previousTail: tailBefore(source.text, job.startOffset, LEDGER_PREVIOUS_TAIL_CHARS), passage };
  }

  async _markFailed(jobId, error) {
    await this._exclusive(async () => {
      const next = clone(this.state);
      let found = null;
      for (const entry of Object.values(next.books)) {
        const job = entry.pending.find(item => item.id === jobId);
        if (job) { found = job; break; }
      }
      if (!found) return;
      found.attempts += 1;
      found.lastAttemptAt = stamp(this.now());
      found.lastError = cleanError(error);
      await this.store.save(next);
      this.state = next;
    });
  }

  /** 预算到线不是坏账，也不是调用失败：不涨 attempts，原文和待补都保留，额度恢复后即可重试。 */
  async _markDeferred(jobId, error) {
    await this._exclusive(async () => {
      const next = clone(this.state);
      let found = null;
      for (const entry of Object.values(next.books)) {
        const job = entry.pending.find(item => item.id === jobId);
        if (job) { found = job; break; }
      }
      if (!found) return;
      found.lastError = cleanError(error);
      found.lastDeferredAt = stamp(this.now());
      await this.store.save(next);
      this.state = next;
    });
  }

  /** 预算账写盘失败不能连累已经付费且校验合格的整理结果；内存里已计入，后续仍会到线停手。 */
  async _recordBudget(meta, failed) {
    if (!this.budget) return;
    try { await this.budget.record({ meta, at: this.now(), failed }); }
    catch (error) { this.logger?.warn?.(`[dsh-bookcase] 云端整理花费没记上：${cleanError(error)}`); }
  }

  async _applySuccess(jobId, outcome) {
    return this._exclusive(async () => {
      const next = clone(this.state);
      let entry = null;
      let job = null;
      for (const candidate of Object.values(next.books)) {
        job = candidate.pending.find(item => item.id === jobId);
        if (job) { entry = candidate; break; }
      }
      if (!job || !entry) return false;
      const update = validateLedgerUpdate(outcome.update, (await this._passageForValidate(job)));
      const at = stamp(this.now());
      const meta = safeMeta(outcome.meta, this.analyst);
      const oldPeople = new Map((entry.ledger?.people ?? []).map(person => [person.name, { ...person }]));
      for (const person of update.people) {
        const previous = oldPeople.get(person.name);
        oldPeople.set(person.name, {
          name: person.name,
          note: person.note,
          firstSeenOffset: previous?.firstSeenOffset ?? job.startOffset,
          lastSeenOffset: job.endOffset,
        });
      }
      const people = [...oldPeople.values()]
        .sort((a, b) => b.lastSeenOffset - a.lastSeenOffset || a.firstSeenOffset - b.firstSeenOffset || a.name.localeCompare(b.name))
        .slice(0, MAX_PEOPLE)
        .sort((a, b) => a.firstSeenOffset - b.firstSeenOffset || a.name.localeCompare(b.name));
      entry.ledger = {
        thread: update.thread,
        open: [...update.open],
        people,
        analyzedThrough: job.endOffset,
        updatedAt: at,
        ...(meta ? { model: meta.model ?? this.analyst.model ?? null, provider: meta.provider ?? this.analyst.provider ?? null } : {}),
      };
      entry.notes.push({
        startOffset: job.startOffset,
        endOffset: job.endOffset,
        event: update.event,
        evidence: [...update.evidence],
        people: update.people.map(person => person.name),
        at,
        ...(meta ? { meta } : {}),
      });
      entry.pending = entry.pending.filter(item => item.id !== jobId);
      await this.store.save(next);
      this.state = next;
      return true;
    });
  }

  async _passageForValidate(job) {
    const source = await this.getSource(job.bookId);
    if (!source || source.version !== job.version) throw new Error('原书版本变了，无法核对这次阅读账的原文依据');
    return source.text.slice(job.startOffset, job.endOffset);
  }

  async _drain() {
    while (!this.closed) {
      const job = this._nextJob();
      if (!job) break;
      let outcome;
      try {
        if (this.budget?.isBlocked()) {
          await this._markDeferred(job.id, this.budget.exceeded());
          break;
        }
        const input = await this._prepare(job);
        // 准备原文期间主人可能刚好把额度调低；发请求前再看一次，预算到线就一次也不发。
        if (this.budget?.isBlocked()) {
          await this._markDeferred(job.id, this.budget.exceeded());
          break;
        }
        try { outcome = await this.analyst.analyze(input); }
        catch (error) {
          // 截断/坏 JSON/超时只要有真实 usage 也计入；余额不足不是异常，上面已处理。
          await this._recordBudget({ provider: error?.provider ?? this.analyst.provider, model: error?.model ?? this.analyst.model, ...(error?.usage ?? {}) }, true);
          throw error;
        }
        await this._recordBudget(outcome?.meta ?? { provider: this.analyst.provider, model: this.analyst.model }, false);
        // 先验一遍，坏输出不进入合并；_applySuccess 保存前还会再按同一段原文校验一次。
        validateLedgerUpdate(outcome?.update, input.passage);
      } catch (error) {
        await this._markFailed(job.id, error);
        break; // 最早的缺口没补上，不拿后面的段越过它改主线；等下一次阅读/重入触发再补。
      }
      try { await this._applySuccess(job.id, outcome); }
      catch (error) {
        try { await this._markFailed(job.id, error); } catch { /* 留待下一次；内存状态仍未更新 */ }
        break;
      }
    }
  }

  kick() {
    if (this.closed) return Promise.resolve();
    if (this.drainPromise) { this.pendingKick = true; return this.drainPromise; }
    const running = this._drain().catch(error => {
      if (typeof this.logger?.warn === 'function') this.logger.warn(`[dsh-bookcase] 阅读账后台队列出错：${cleanError(error)}`);
    }).finally(() => {
      if (this.drainPromise !== running) return;
      this.drainPromise = null;
      if (this.pendingKick) { this.pendingKick = false; this.kick(); }
    });
    this.drainPromise = running;
    return running;
  }

  async waitForIdle() {
    while (this.drainPromise) await this.drainPromise;
  }

  snapshotFor(bookId) {
    const entry = this.state.books[bookId];
    if (!entry) return { status: 'missing', ledger: null, pendingCount: 0, lastError: null, analyzedThrough: null };
    const pending = entry.pending;
    const lastError = pending.length ? (pending.find(job => job.lastError)?.lastError ?? null) : null;
    const status = pending.length ? (this.drainPromise || !lastError ? 'pending' : 'failed') : entry.ledger ? 'ready' : 'missing';
    return {
      status,
      ledger: entry.ledger ? clone(entry.ledger) : null,
      pendingCount: pending.length,
      pendingAttempts: pending.length ? Math.max(...pending.map(job => job.attempts ?? 0)) : 0,
      lastError: lastError ? cleanError(lastError) : null,
      analyzedThrough: entry.ledger?.analyzedThrough ?? null,
    };
  }

  continuityFor(bookId, rawTail = '') {
    return { ...this.snapshotFor(bookId), rawTail: String(rawTail || '').slice(-4000) };
  }

  async close() {
    this.closed = true;
    await this.waitForIdle();
  }
}
