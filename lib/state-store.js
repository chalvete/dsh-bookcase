import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { StateCorruptError } from './errors.js';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function freshState() {
  return {
    schemaVersion: 1,
    books: {},
    currentBookId: null,
    lastRead: null,
    settings: { enabled: true },
    recommendations: [],
    trash: [],
    wishes: [],
    notes: [],
  };
}

export function validateState(state) {
  if (!isRecord(state) || state.schemaVersion !== 1) throw new StateCorruptError('版本不对或根结构不是对象');
  if (!isRecord(state.books)) throw new StateCorruptError('books 不是对象');
  if (!isRecord(state.settings) || typeof state.settings.enabled !== 'boolean') throw new StateCorruptError('缺少阅读开关');
  if (!Array.isArray(state.recommendations)) throw new StateCorruptError('recommendations 不是数组');
  if (state.currentBookId !== null && typeof state.currentBookId !== 'string') throw new StateCorruptError('当前书目标识无效');
  if (state.lastRead !== null && !isRecord(state.lastRead)) throw new StateCorruptError('lastRead 无效');
  // 旧状态没有回收站字段；读入内存时补空数组，下一次真正写盘才带上，不主动改旧文件。
  if (state.trash === undefined) state.trash = [];
  if (!Array.isArray(state.trash)) throw new StateCorruptError('trash 不是数组');
  const trashIds = new Set();
  for (const item of state.trash) {
    if (!isRecord(item) || typeof item.id !== 'string' || !/^trash-[0-9a-f-]{36}$/.test(item.id) || trashIds.has(item.id)
      || typeof item.bookId !== 'string' || !item.bookId || typeof item.title !== 'string'
      || typeof item.fileName !== 'string' || !item.fileName || path.basename(item.fileName) !== item.fileName
      || item.fileName === '.' || item.fileName === '..' || typeof item.trashedAt !== 'string'
      || typeof item.wasCurrent !== 'boolean' || !(item.progress === null || isRecord(item.progress))
      || !(item.lastRead === null || isRecord(item.lastRead)) || !(item.memory === null || isRecord(item.memory))) {
      throw new StateCorruptError('回收站记录结构不对');
    }
    trashIds.add(item.id);
  }
  // 心愿是她亲手写的卡；旧状态无此字段时同样只在内存补空数组，不主动改写旧盘。
  if (state.wishes === undefined) state.wishes = [];
  if (!Array.isArray(state.wishes)) throw new StateCorruptError('wishes 不是数组');
  const wishIds = new Set();
  const validWish = new Set(['awaiting_owner', 'accepted', 'deferred', 'fulfilled', 'withdrawn']);
  for (const wish of state.wishes) {
    if (!isRecord(wish) || typeof wish.id !== 'string' || !/^wish-[0-9a-f-]{36}$/.test(wish.id) || wishIds.has(wish.id)
      || typeof wish.title !== 'string' || !wish.title || typeof wish.url !== 'string' || !wish.url
      || typeof wish.reason !== 'string' || !wish.reason || !validWish.has(wish.status)
      || typeof wish.createdAt !== 'string' || typeof wish.updatedAt !== 'string'
      || !(wish.ownerReply === null || typeof wish.ownerReply === 'string')
      || !(wish.attached === null || isRecord(wish.attached))
      || !(wish.delivery === null || wish.delivery === undefined || isRecord(wish.delivery))
      || !Array.isArray(wish.history)) {
      throw new StateCorruptError('心愿卡记录结构不对');
    }
    wishIds.add(wish.id);
  }
  // 她本人写的感想、句级批注单独存；旧状态没有就只在内存补空数组，下一次真正保存才落盘。
  if (state.notes === undefined) state.notes = [];
  if (!Array.isArray(state.notes)) throw new StateCorruptError('notes 不是数组');
  const noteIds = new Set();
  for (const note of state.notes) {
    if (!isRecord(note) || typeof note.id !== 'string' || !/^note-[0-9a-f-]{36}$/.test(note.id) || noteIds.has(note.id)
      || !['reflection', 'annotation'].includes(note.kind)
      || typeof note.bookId !== 'string' || !note.bookId || typeof note.bookTitle !== 'string' || !note.bookTitle
      || typeof note.body !== 'string' || !note.body || typeof note.createdAt !== 'string' || !note.createdAt
      || typeof note.updatedAt !== 'string' || !note.updatedAt || typeof note.version !== 'string' || !note.version) {
      throw new StateCorruptError('她的读书小记结构不对');
    }
    const max = note.kind === 'reflection' ? 120 : 60;
    if ([...note.body].length > max) throw new StateCorruptError('她的读书小记超过字数上限');
    if (note.kind === 'reflection') {
      if (!Number.isInteger(note.startOffset) || !Number.isInteger(note.endOffset) || note.startOffset < 0 || note.endOffset <= note.startOffset
        || typeof note.context !== 'string' || !note.context) throw new StateCorruptError('她的段末感想锚点不对');
    } else if (!Number.isInteger(note.sentenceStart) || !Number.isInteger(note.sentenceEnd) || note.sentenceStart < 0 || note.sentenceEnd <= note.sentenceStart
      || typeof note.sentenceText !== 'string' || !note.sentenceText || typeof note.quoteText !== 'string' || !note.quoteText) {
      throw new StateCorruptError('她的句级批注锚点不对');
    }
    noteIds.add(note.id);
  }
  for (const [id, progress] of Object.entries(state.books)) {
    if (!isRecord(progress) || !Number.isInteger(progress.offset) || progress.offset < 0
      || !Number.isInteger(progress.charsRead) || progress.charsRead < 0
      || typeof progress.anchor !== 'string' || typeof progress.version !== 'string') {
      throw new StateCorruptError(`书目 ${id} 的书签结构不对`);
    }
  }
  return state;
}

/** 只读写插件自己的状态目录；先写同目录临时文件再原子替换，坏文件不静默重置。 */
export class StateStore {
  constructor(dataDir) {
    if (typeof dataDir !== 'string' || !dataDir.trim()) throw new TypeError('dataDir 不能为空');
    this.dataDir = path.resolve(dataDir);
    this.file = path.join(this.dataDir, 'bookcase-state.json');
  }

  async load() {
    let raw;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return freshState();
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new StateCorruptError(`不是有效 JSON（${error.message}）`);
    }
    return structuredClone(validateState(parsed));
  }

  async save(nextState) {
    validateState(nextState);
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
