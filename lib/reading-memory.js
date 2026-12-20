/**
 * 书柜自己的“幕后阅读账”：与她的书签分开存，只记云端辅助理解的增量结果。
 * 它不是她的私人感想，也不是原文。输出不合法、原文已变或请求失败时，任务留待重做，不拿半成品接线。
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = value => structuredClone(value);
const cp = value => [...value];
const collapse = value => value.replace(/\s+/gu, ' ').trim();

export const MAX_PEOPLE = 12;

export function freshReadingMemory() {
  return { schemaVersion: 1, books: {} };
}

function corrupt(detail) {
  const error = new Error(`阅读账文件读不了：${detail}`);
  error.code = 'READING_MEMORY_CORRUPT';
  return error;
}

export function validateReadingMemory(state) {
  if (!isRecord(state) || state.schemaVersion !== 1 || !isRecord(state.books)) throw corrupt('根结构或版本不对');
  for (const [id, entry] of Object.entries(state.books)) {
    if (!isRecord(entry) || typeof entry.version !== 'string' || !Array.isArray(entry.notes) || !Array.isArray(entry.pending)) throw corrupt(`书目 ${id} 的结构不对`);
    if (entry.ledger !== null) {
      const ledger = entry.ledger;
      if (!isRecord(ledger) || typeof ledger.thread !== 'string' || !Array.isArray(ledger.open) || !ledger.open.every(x => typeof x === 'string')
        || !Array.isArray(ledger.people) || !Number.isInteger(ledger.analyzedThrough) || ledger.analyzedThrough < 0 || typeof ledger.updatedAt !== 'string') {
        throw corrupt(`书目 ${id} 的阅读账结构不对`);
      }
      for (const person of ledger.people) {
        if (!isRecord(person) || typeof person.name !== 'string' || typeof person.note !== 'string'
          || !Number.isInteger(person.firstSeenOffset) || !Number.isInteger(person.lastSeenOffset)) throw corrupt(`书目 ${id} 的人物账结构不对`);
      }
    }
    for (const note of entry.notes) {
      if (!isRecord(note) || !Number.isInteger(note.startOffset) || !Number.isInteger(note.endOffset)
        || typeof note.event !== 'string' || !Array.isArray(note.evidence) || !Array.isArray(note.people) || typeof note.at !== 'string') throw corrupt(`书目 ${id} 有坏的分段理解记录`);
    }
    for (const job of entry.pending) {
      if (!isRecord(job) || typeof job.id !== 'string' || !Number.isInteger(job.startOffset) || !Number.isInteger(job.endOffset)
        || typeof job.version !== 'string' || typeof job.excerptHash !== 'string' || typeof job.at !== 'string'
        || !Number.isInteger(job.attempts) || !(job.lastError === null || typeof job.lastError === 'string')) throw corrupt(`书目 ${id} 有坏的待整理任务`);
    }
  }
  return state;
}

export class ReadingMemoryStore {
  constructor(dataDir) {
    if (typeof dataDir !== 'string' || !dataDir.trim()) throw new TypeError('dataDir 不能为空');
    this.dataDir = path.resolve(dataDir);
    this.file = path.join(this.dataDir, 'bookcase-reading-memory.json');
  }

  async load() {
    let raw;
    try { raw = await readFile(this.file, 'utf8'); }
    catch (error) { if (error?.code === 'ENOENT') return freshReadingMemory(); throw error; }
    let parsed;
    try { parsed = JSON.parse(raw); } catch (error) { throw corrupt(`不是有效 JSON（${error.message}）`); }
    return clone(validateReadingMemory(parsed));
  }

  async save(nextState) {
    validateReadingMemory(nextState);
    await mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmp, `${JSON.stringify(nextState, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
      await rename(tmp, this.file);
    } catch (error) {
      await unlink(tmp).catch(() => {});
      throw error;
    }
  }
}

/**
 * 只收云端阅读账更新需要的最少字段。关键事件必须由新段原文的摘句证明；
 * 空白只做归一化，不收模型凭印象改写过的“引文”。
 */
export function validateLedgerUpdate(value, passage) {
  if (!isRecord(value)) throw new Error('阅读账结果不是 JSON 对象');
  const allowed = new Set(['event', 'evidence', 'thread', 'open', 'people']);
  if (!Object.keys(value).every(key => allowed.has(key)) || Object.keys(value).length !== allowed.size) throw new Error('阅读账结果字段不完整或夹带了其他字段');
  const needText = (input, name, max, optional = false) => {
    if (typeof input !== 'string') throw new Error(`${name} 必须是文字`);
    const clean = collapse(input);
    if (!clean && !optional) throw new Error(`${name} 不能为空`);
    if (cp(clean).length > max) throw new Error(`${name} 超过 ${max} 字`);
    return clean;
  };
  const event = needText(value.event, 'event', 200);
  if (!Array.isArray(value.evidence) || value.evidence.length < 1 || value.evidence.length > 3) throw new Error('evidence 必须是 1 到 3 句原文摘录');
  const source = collapse(passage);
  const evidence = value.evidence.map((line, index) => {
    const quote = needText(line, `evidence[${index}]`, 300);
    if (!source.includes(quote)) throw new Error('阅读账的原文依据不在刚读到的新段里');
    return quote;
  });
  const thread = needText(value.thread, 'thread', 240);
  if (!Array.isArray(value.open) || value.open.length > 4) throw new Error('open 最多 4 条');
  const open = value.open.map((line, index) => needText(line, `open[${index}]`, 100));
  if (!Array.isArray(value.people) || value.people.length > 10) throw new Error('people 最多 10 人');
  const seen = new Set();
  const people = value.people.map((person, index) => {
    if (!isRecord(person) || Object.keys(person).some(key => !['name', 'note'].includes(key)) || Object.keys(person).length !== 2) throw new Error(`people[${index}] 只能有 name 和 note`);
    const name = needText(person.name, `people[${index}].name`, 24);
    const note = needText(person.note, `people[${index}].note`, 80);
    if (seen.has(name)) throw new Error('people 里有重复姓名');
    seen.add(name);
    return { name, note };
  });
  return { event, evidence, thread, open, people };
}
