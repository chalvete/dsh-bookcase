import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import {
  AmbiguousBookError, BookChangedError, BookmarkInvalidError, BookNotFoundError, BookcaseError,
  ImportError, InvalidTransitionError, NoCurrentBookError, NoLastReadingError, ReadingPausedError,
  RecommendationNotFoundError, StateCorruptError, TrashError, ValidationError, WishError, WishNotFoundError,
  NoteError, NoteNotFoundError, NoteAnchorError,
} from './errors.js';
import { DEFAULT_DOWNLOAD_TIMEOUT_MS, decodeTxtBytes, downloadGitHubTxt, inspectGitHubTextUrl, installTxtToLibrary } from './book-intake.js';
import { LocalTxtSource } from './sources/local-txt.js';
import { SourceRegistry } from './sources/registry.js';
import { StateStore } from './state-store.js';
import { ReadingContinuity, DEFAULT_REENTRY_GAP_MS, tailBefore } from './continuity.js';
import { BookcaseBudget, freshBudget } from './budget.js';
import { ReadingMemoryStore, validateReadingMemory } from './reading-memory.js';
import { OWNER_PAGE_CHARS, ownerBookmarkPage, sliceOwnerPage } from './owner-reader.js';
import { locateAnnotationAnchor, normalizeNoteBody, normalizeNoteQuote, tailContext, MAX_NOTES_PER_PASSAGE, MAX_NOTES_PER_SENTENCE } from './notes.js';
import {
  anchorAt, compactKey, countCodePoints, hashText, isCodePointBoundary, nextFragment,
  normalizeSegmentOptions, searchKey,
} from './text.js';

class Serial {
  tail = Promise.resolve();

  run(task) {
    const result = this.tail.then(task);
    this.tail = result.then(() => {}, () => {});
    return result;
  }
}

function timestamp(now) {
  const value = now();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('时间源返回了无效时间');
  return date.toISOString();
}

function optionalText(value, name, maxLength) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ValidationError(`${name} 必须是文字`);
  const text = value.trim();
  if (text.length > maxLength) throw new ValidationError(`${name} 最多 ${maxLength} 个字符`);
  return text;
}

function copy(value) { return structuredClone(value); }

/** 跨目录移动单个书柜副本；目标必须不存在。跨盘时独占复制成功后才移除源文件。 */
async function moveFileExclusive(source, target) {
  try { await rename(source, target); }
  catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    await copyFile(source, target, fsConstants.COPYFILE_EXCL);
    try { await unlink(source); }
    catch (removeError) { await unlink(target).catch(() => {}); throw removeError; }
  }
}

async function exists(target) {
  try { await stat(target); return true; }
  catch (error) { if (error?.code === 'ENOENT') return false; throw error; }
}

export const MAX_WITHDRAWN_WISHES = 10;

class BookcaseCore {
  constructor({ libraryDir, dataDir, store, registry, state, segment, now, makeId }) {
    this.libraryDir = libraryDir;
    this.dataDir = dataDir;
    this.trashDir = path.join(dataDir, 'bookcase-trash');
    this.memoryHooks = null;
    this.store = store;
    this.registry = registry;
    this.state = state;
    this.segment = segment;
    this.now = now;
    this.makeId = makeId;
    this.serial = new Serial();
    this.context = { libraryDir };
  }

  async books() {
    return this.registry.listAll(this.context);
  }

  async resolveBook(query) {
    const text = typeof query === 'string' ? query.trim() : '';
    if (!text) throw new BookNotFoundError(String(query ?? ''));
    const books = await this.books();
    const byId = books.find(book => book.id === text);
    if (byId) return byId;
    const lowered = text.toLowerCase();
    const exactTitle = books.filter(book => book.title.trim().toLowerCase() === lowered);
    if (exactTitle.length === 1) return exactTitle[0];
    const compactQuery = compactKey(text);
    const looseQuery = searchKey(text);
    if (!compactQuery) throw new BookNotFoundError(text);
    const matches = books.filter(book => {
      const full = compactKey(book.title);
      const loose = searchKey(book.title);
      return (compactQuery && (full.includes(compactQuery) || loose.includes(compactQuery)))
        || (looseQuery && loose.includes(looseQuery));
    });
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) throw new AmbiguousBookError(text, matches.map(book => ({ id: book.id, title: book.title })));
    throw new BookNotFoundError(text);
  }

  async shelf() {
    const books = await this.books();
    const rows = [];
    for (const book of books) {
      const progress = this.state.books[book.id];
      let totalChars = null;
      let status = progress ? 'reading' : 'unread';
      try {
        const loaded = await this.registry.load(book, this.context);
        totalChars = countCodePoints(loaded.text);
        if (progress) {
          if (progress.version !== loaded.version) status = 'changed';
          else if (progress.charsRead === totalChars) status = 'finished';
        }
      } catch (error) {
        if (progress) status = 'unreadable';
        else status = 'unavailable';
        rows.push({ ...copy(book), progress: progress ? { charsRead: progress.charsRead, totalChars: null } : { charsRead: 0, totalChars: null }, status, error: error.message });
        continue;
      }
      const charsRead = progress?.charsRead ?? 0;
      rows.push({
        ...copy(book),
        progress: { charsRead, totalChars },
        status,
        percent: totalChars === 0 ? (charsRead > 0 ? 100 : 0) : Math.min(100, Math.floor(charsRead * 100 / totalChars)),
      });
    }
    return { enabled: this.state.settings.enabled, currentBookId: this.state.currentBookId, books: rows };
  }

  async readNext(query) {
    return this.serial.run(async () => {
      if (!this.state.settings.enabled) throw new ReadingPausedError();
      let book;
      if (query !== undefined && query !== null && String(query).trim() !== '') {
        book = await this.resolveBook(String(query));
      } else {
        const current = this.state.currentBookId;
        if (!current) throw new NoCurrentBookError();
        book = (await this.books()).find(item => item.id === current);
        if (!book) throw new BookNotFoundError(current);
      }
      const { text, version } = await this.registry.load(book, this.context);
      const totalChars = countCodePoints(text);
      const old = this.state.books[book.id];
      if (old && old.version !== version) throw new BookChangedError();
      const offset = old?.offset ?? 0;
      const charsRead = old?.charsRead ?? 0;
      const previousReadAt = old?.updatedAt ?? null;
      const previousTail = offset > 0 ? tailBefore(text, offset, 500) : '';
      const previousLastRead = old?.charsRead > 0 && this.state.lastRead?.bookId === book.id ? copy(this.state.lastRead) : null;
      if (!isCodePointBoundary(text, offset)) throw new BookmarkInvalidError('书签不在字符边界');
      if (old && anchorAt(text, offset) !== old.anchor) throw new BookmarkInvalidError('书签锚点对不上');
      if (charsRead > totalChars) throw new BookmarkInvalidError('已读字数超过原书长度');
      if (offset === text.length) {
        return {
          book: { id: book.id, title: book.title }, text: '', readChars: 0, progressed: false,
          alreadyFinished: true, finished: true, totalChars,
          progress: { charsRead, totalChars, remainingChars: 0 },
        };
      }
      const fragment = nextFragment(text, offset, this.segment);
      const newCharsRead = charsRead + fragment.count;
      const at = timestamp(this.now);
      const progress = {
        offset: fragment.end,
        charsRead: newCharsRead,
        totalChars,
        anchor: anchorAt(text, fragment.end),
        version,
        updatedAt: at,
      };
      const next = copy(this.state);
      next.books[book.id] = progress;
      next.currentBookId = book.id;
      next.lastRead = {
        bookId: book.id,
        title: book.title,
        startOffset: offset,
        endOffset: fragment.end,
        version,
        excerptHash: hashText(fragment.text),
        at,
      };
      await this.store.save(next);
      this.state = next;
      return {
        book: { id: book.id, title: book.title }, text: fragment.text, readChars: fragment.count,
        progressed: true, alreadyFinished: false, finished: fragment.finished, totalChars,
        progress: { charsRead: newCharsRead, totalChars, remainingChars: totalChars - newCharsRead },
        previousOffset: offset, previousReadAt, previousTail, previousChars: charsRead,
        version, endOffset: fragment.end, readAt: at, previousLastRead,
      };
    });
  }

  async rereadLast() {
    return this.serial.run(async () => {
      if (!this.state.settings.enabled) throw new ReadingPausedError();
      const last = this.state.lastRead;
      if (!last) throw new NoLastReadingError();
      if (!Number.isInteger(last.startOffset) || !Number.isInteger(last.endOffset)
        || typeof last.version !== 'string' || typeof last.excerptHash !== 'string') {
        throw new StateCorruptError('上一段阅读记录不完整');
      }
      const book = (await this.books()).find(item => item.id === last.bookId);
      if (!book) throw new BookNotFoundError(last.title ?? last.bookId);
      const { text, version } = await this.registry.load(book, this.context);
      if (version !== last.version || !isCodePointBoundary(text, last.startOffset)
        || !isCodePointBoundary(text, last.endOffset) || last.startOffset > last.endOffset) {
        throw new BookChangedError();
      }
      const fragment = text.slice(last.startOffset, last.endOffset);
      if (hashText(fragment) !== last.excerptHash) throw new BookChangedError();
      const totalChars = countCodePoints(text);
      return {
        book: { id: book.id, title: book.title }, text: fragment, readChars: countCodePoints(fragment),
        progressed: false, reread: true, finished: last.endOffset === text.length, totalChars,
        progress: { charsRead: this.state.books[book.id]?.charsRead ?? 0, totalChars },
        version, startOffset: last.startOffset, endOffset: last.endOffset,
      };
    });
  }

  /** 只读：取当前或指定书的停点、已整理进度的原文尾巴；不翻页、不改书签、不触发云端调用。 */
  async resumeInfo(query) {
    return this.serial.run(async () => {
      if (!this.state.settings.enabled) throw new ReadingPausedError();
      let book;
      if (query !== undefined && query !== null && String(query).trim() !== '') book = await this.resolveBook(String(query));
      else {
        const current = this.state.currentBookId;
        if (!current) throw new NoCurrentBookError();
        book = (await this.books()).find(item => item.id === current);
        if (!book) throw new BookNotFoundError(current);
      }
      const progress = this.state.books[book.id];
      if (!progress) return { book: { id: book.id, title: book.title }, hasRead: false, charsRead: 0 };
      const { text, version } = await this.registry.load(book, this.context);
      if (progress.version !== version) throw new BookChangedError();
      if (!isCodePointBoundary(text, progress.offset) || anchorAt(text, progress.offset) !== progress.anchor) throw new BookmarkInvalidError('书签锚点对不上');
      const totalChars = countCodePoints(text);
      return {
        book: { id: book.id, title: book.title }, hasRead: true, charsRead: progress.charsRead, totalChars,
        previousReadAt: progress.updatedAt ?? null, previousTail: progress.offset > 0 ? tailBefore(text, progress.offset, 500) : '',
        progress: { charsRead: progress.charsRead, totalChars, remainingChars: totalChars - progress.charsRead },
        version, lastRead: this.state.lastRead?.bookId === book.id ? copy(this.state.lastRead) : null,
      };
    });
  }

  /**
   * 只给主人原文页用：只读原书快照，按页返回原文和唯一的历史停点。
   * 不写书签、不改变当前书目、不读取或生成云端摘要，也不调用任何模型。
   */
  async readOwnerPage(bookId, { page = null, charsPerPage = OWNER_PAGE_CHARS } = {}) {
    return this.serial.run(async () => {
      if (typeof bookId !== 'string' || !bookId.trim()) throw new ValidationError('书柜编号不能为空');
      if (!Number.isInteger(charsPerPage) || charsPerPage < 80 || charsPerPage > 4000) throw new ValidationError('每页字数参数不合理');
      if (page !== null && (!Number.isInteger(page) || page < 0)) throw new ValidationError('页码必须是非负整数');
      const book = (await this.books()).find(item => item.id === bookId);
      if (!book) throw new BookNotFoundError(bookId);
      const { text, version } = await this.registry.load(book, this.context);
      const totalChars = countCodePoints(text);
      const totalPages = Math.max(1, Math.ceil(totalChars / charsPerPage));
      const progress = this.state.books[book.id] ?? null;
      let bookmark = null;
      if (progress) {
        let status = 'reading';
        let offset = null;
        if (progress.version !== version || !Number.isInteger(progress.offset) || !isCodePointBoundary(text, progress.offset)
          || progress.offset < 0 || progress.offset > text.length || progress.offset > 0 && anchorAt(text, progress.offset) !== progress.anchor) {
          status = 'changed';
        } else {
          offset = progress.offset;
          if (progress.charsRead >= totalChars) status = 'finished';
        }
        bookmark = {
          status, offset, charsRead: progress.charsRead, totalChars,
          pageIndex: status === 'changed' ? null : Math.min(totalPages - 1, ownerBookmarkPage(progress.charsRead, charsPerPage)),
          updatedAt: progress.updatedAt ?? null,
        };
      }
      const index = page === null ? (bookmark && bookmark.pageIndex !== null ? bookmark.pageIndex : 0) : page;
      if (index >= totalPages) throw new ValidationError('这一页已经超出原书范围');
      const slice = sliceOwnerPage(text, index * charsPerPage, charsPerPage);
      return {
        book: { id: book.id, title: book.title },
        version,
        page: {
          index, totalPages, charsPerPage, startOffset: slice.startOffset, endOffset: slice.endOffset,
          startChar: slice.startChar, endChar: slice.endChar,
        },
        text: slice.text,
        bookmark,
      };
    });
  }

  async setReadingEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new ValidationError('阅读开关必须是 true 或 false');
    return this.serial.run(async () => {
      if (this.state.settings.enabled === enabled) return { enabled };
      const next = copy(this.state);
      next.settings.enabled = enabled;
      await this.store.save(next);
      this.state = next;
      return { enabled };
    });
  }

  listRecommendations() {
    return copy(this.state.recommendations).map(record => {
      if (record.reference?.kind === 'external-url') {
        try {
          const source = inspectGitHubTextUrl(record.reference.url);
          record.transfer = { kind: 'github-txt', supported: true, fileName: source.fileName };
        } catch (error) {
          record.transfer = { kind: 'unsupported', supported: false, reason: error instanceof BookcaseError ? error.message : '这个外部来源现在不能入柜' };
        }
      }
      return record;
    });
  }

  /** 上次进程在下载途中退出时，不能永远显示“正在下载”；只把传输标为失败，原文和推荐都保留。 */
  async recoverInterruptedTransfers() {
    return this.serial.run(async () => {
      let changed = false;
      const next = copy(this.state);
      const at = timestamp(this.now);
      for (const record of next.recommendations) {
        if (record.delivery?.kind !== 'github-txt' || record.delivery.state !== 'downloading') continue;
        record.delivery = { ...record.delivery, state: 'failed', failedAt: at, error: '上次从 GitHub 下载时进程中断了，没有加入书柜，可以重试。' };
        record.history.push({ at, actor: 'owner', action: 'github_download_interrupted', attemptId: record.delivery.attemptId });
        changed = true;
      }
      for (const wish of next.wishes ?? []) {
        if (wish.delivery?.kind !== 'github-txt' || wish.delivery.state !== 'downloading') continue;
        wish.delivery = { ...wish.delivery, state: 'failed', failedAt: at, error: '上次附版本时进程中断了，没有加入书柜；心愿还在，可以重试。' };
        wish.history.push({ at, actor: 'owner', action: 'wish_download_interrupted', attemptId: wish.delivery.attemptId });
        changed = true;
      }
      if (changed) { await this.store.save(next); this.state = next; }
    });
  }

  async beginGithubTransfer(id) {
    return this.serial.run(async () => {
      const index = this.state.recommendations.findIndex(item => item.id === id);
      if (index < 0) throw new RecommendationNotFoundError(id);
      const current = this.state.recommendations[index];
      if (current.status !== 'interested') throw new InvalidTransitionError('只有她明确感兴趣且还没处理的推荐，你才能同意并入柜');
      if (current.reference?.kind !== 'external-url') throw new InvalidTransitionError('这条推荐不是外部 GitHub 链接');
      const source = inspectGitHubTextUrl(current.reference.url);
      if (current.delivery?.kind === 'github-txt' && current.delivery.state === 'downloading') {
        throw new InvalidTransitionError('这条 GitHub 推荐正在下载，不用重复点；等这次完成或失败后再看');
      }
      const at = timestamp(this.now);
      const attemptId = `github-${randomUUID()}`;
      const next = copy(this.state);
      const record = next.recommendations[index];
      record.delivery = { kind: 'github-txt', state: 'downloading', attemptId, startedAt: at, fileName: source.fileName };
      record.history.push({ at, actor: 'owner', action: 'github_download_started', attemptId });
      await this.store.save(next);
      this.state = next;
      return copy(record);
    });
  }

  async failGithubTransfer(id, attemptId, error) {
    return this.serial.run(async () => {
      const index = this.state.recommendations.findIndex(item => item.id === id);
      if (index < 0) throw new RecommendationNotFoundError(id);
      const current = this.state.recommendations[index];
      if (current.delivery?.kind !== 'github-txt' || current.delivery.attemptId !== attemptId || current.delivery.state !== 'downloading') return copy(current);
      const at = timestamp(this.now);
      const message = String(error?.message || '从 GitHub 下载没有成功').replace(/\s+/gu, ' ').trim().slice(0, 320);
      const next = copy(this.state);
      const record = next.recommendations[index];
      record.delivery = { ...record.delivery, state: 'failed', failedAt: at, error: message };
      record.history.push({ at, actor: 'owner', action: 'github_download_failed', attemptId, error: message });
      await this.store.save(next);
      this.state = next;
      return copy(record);
    });
  }

  /** 下载与校验已在网络侧完成；这里串行地独占命名入架并提交审批。状态落盘失败就回滚这次新增的文件。 */
  async completeGithubTransfer(id, attemptId, file) {
    return this.serial.run(async () => {
      const index = this.state.recommendations.findIndex(item => item.id === id);
      if (index < 0) throw new RecommendationNotFoundError(id);
      const current = this.state.recommendations[index];
      if (current.status !== 'interested' || current.delivery?.attemptId !== attemptId || current.delivery?.state !== 'downloading') {
        throw new InvalidTransitionError('这条推荐的状态已经变了，这次下载没有加入书柜；她没有被改成获准阅读。');
      }
      let installed;
      try { installed = await installTxtToLibrary({ libraryDir: this.libraryDir, fileNameHint: file.fileName, text: file.text }); }
      catch (error) {
        if (error instanceof ImportError) throw error;
        throw new ImportError('文件下载和校验成功了，但保存到书柜目录时失败，没有加入书柜；可以重试。');
      }
      try {
        const listed = await this.books();
        const book = listed.find(item => item.source?.locator?.relativePath === installed.fileName);
        const at = timestamp(this.now);
        const next = copy(this.state);
        const record = next.recommendations[index];
        record.status = 'approved';
        record.decidedAt = at;
        record.delivery = {
          kind: 'github-txt', state: 'installed', attemptId, startedAt: current.delivery.startedAt, installedAt: at,
          sourceUrl: file.sourceUrl, rawUrl: file.rawUrl, fileName: installed.fileName, title: installed.title,
          bookId: book?.id ?? null, bytes: installed.bytes, chars: installed.chars,
        };
        record.history.push({ at, actor: 'owner', action: 'owner_approve', bookId: book?.id ?? null, fileName: installed.fileName });
        await this.store.save(next);
        this.state = next;
        return copy(record);
      } catch (error) {
        await unlink(installed.path).catch(() => {});
        if (error instanceof ImportError) throw error;
        throw new ImportError('下载和校验成功了，但书柜没把这次入柜状态记下来；刚新增的副本已撤回，可以重试。');
      }
    });
  }

  /** 主人从本机选择的 TXT 只留一份规范化副本，不覆盖原文件，也不改她的当前书或书签。 */
  async importLocalTxt(input = {}) {
    return this.serial.run(() => this._importLocalTxtUnlocked(input));
  }

  async _importLocalTxtUnlocked(input = {}) {
      const name = input?.filename;
      if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[\\/\u0000-\u001f\u007f]/u.test(name) || path.basename(name) !== name) {
        throw new ValidationError('本机导入的文件名无效，只能导入单个 TXT 文件');
      }
      if (!/\.txt$/i.test(name) || name.length <= 4) throw new ValidationError('本机导入只收 .txt 文件');
      const decoded = decodeTxtBytes(input.bytes);
      let installed;
      try { installed = await installTxtToLibrary({ libraryDir: this.libraryDir, fileNameHint: name, text: decoded.text }); }
      catch (error) {
        if (error instanceof ImportError) throw error;
        throw new ImportError('TXT 内容可以读，但保存到书柜目录时失败，没有加入书柜；请检查目录权限或空间后再试。');
      }
      const listed = await this.books();
      const book = listed.find(item => item.source?.locator?.relativePath === installed.fileName);
      if (!book) {
        await unlink(installed.path).catch(() => {});
        throw new ImportError('书已经写到书柜目录，但书架暂时没识别出来；这次新增的副本已撤回，可以刷新后重试。');
      }
      return { book: copy(book), bytes: installed.bytes, chars: installed.chars };
  }

  // —— 她的心愿卡：内容由她亲手写；主人只回应、附合法可读版本，绝不把普通网页抓成全文 ——
  _wishIndex(id) {
    if (typeof id !== 'string' || !/^wish-[0-9a-f-]{36}$/.test(id)) throw new WishNotFoundError(String(id ?? ''));
    const index = this.state.wishes.findIndex(item => item.id === id);
    if (index < 0) throw new WishNotFoundError(id);
    return index;
  }

  _normalizeWishContent(input, current = null) {
    const title = optionalText(input?.title !== undefined ? input.title : current?.title, '书名', 300);
    const urlText = optionalText(input?.url !== undefined ? input.url : current?.url, '来源链接', 4096);
    const reason = optionalText(input?.reason !== undefined ? input.reason : current?.reason, '想读理由', 1000);
    if (!title) throw new ValidationError('心愿要写书名，由你自己写想读的那一本');
    if (!urlText) throw new ValidationError('心愿要写看到它的来源链接');
    let parsed;
    try { parsed = new URL(urlText); } catch { throw new ValidationError('来源链接格式不对，要写完整的 http 或 https 链接'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new ValidationError('来源链接只收不含账号口令的 http 或 https 地址');
    if (!reason) throw new ValidationError('心愿要写你自己想读的理由，不能留空');
    return { title, url: parsed.href, reason };
  }

  _publicWish(record, availableBookIds = null) {
    const publicCopy = copy(record);
    delete publicCopy.revision;
    if (availableBookIds && publicCopy.attached?.bookId) publicCopy.bookAvailable = availableBookIds.has(publicCopy.attached.bookId);
    return publicCopy;
  }

  async listWishes() {
    return this.serial.run(async () => {
      const listed = await this.books();
      const available = new Set(listed.map(book => book.id));
      return copy(this.state.wishes).map(record => this._publicWish(record, available));
    });
  }

  async createWish(input = {}) {
    return this.serial.run(async () => {
      const content = this._normalizeWishContent(input);
      if (this.state.wishes.some(item => ['awaiting_owner', 'accepted', 'deferred'].includes(item.status) && item.url === content.url)) {
        throw new WishError('这个来源链接已经有一张还没撤回、还没实现的心愿了，可以直接查看或修改那张卡。', 'WISH_CONFLICT');
      }
      const at = timestamp(this.now);
      const id = `wish-${this.makeId()}`;
      const record = {
        id, ...content, revision: 1, status: 'awaiting_owner', ownerReply: null,
        createdAt: at, updatedAt: at, respondedAt: null, repliedAt: null, closedAt: null,
        attached: null, delivery: null,
        history: [{ at, actor: 'reader', action: 'wish_created' }],
      };
      const next = copy(this.state);
      next.wishes.push(record);
      await this.store.save(next);
      this.state = next;
      return this._publicWish(record);
    });
  }

  async editWish(id, input = {}) {
    return this.serial.run(async () => {
      const index = this._wishIndex(id);
      const current = this.state.wishes[index];
      if (current.status === 'fulfilled') throw new WishError('这张心愿已经实现并锁定，想读别的书就另写一张新卡。');
      if (current.status === 'withdrawn') throw new WishError('这张心愿已经撤回，灰卡只读；如果又想要了，请重新写一张新卡。');
      if (current.delivery?.state === 'downloading') throw new WishError('G正在为这张心愿附版本，等这次下载结束或失败后再改；你也可以先撤回。');
      const content = this._normalizeWishContent(input, current);
      if (this.state.wishes.some(item => item.id !== id && ['awaiting_owner', 'accepted', 'deferred'].includes(item.status) && item.url === content.url)) {
        throw new WishError('这个来源链接已经在另一张进行中的心愿里，不用重复写。', 'WISH_CONFLICT');
      }
      if (content.title === current.title && content.url === current.url && content.reason === current.reason) return this._publicWish(current);
      const at = timestamp(this.now);
      const next = copy(this.state);
      const record = next.wishes[index];
      record.revision = (record.revision ?? 1) + 1;
      record.title = content.title; record.url = content.url; record.reason = content.reason;
      record.status = 'awaiting_owner'; record.updatedAt = at; record.respondedAt = null;
      // 她改的是全新内容，旧回应不再当作对这张卡的答复；旧字进历史，当前回复清空，请主人重新看。
      const superseded = record.ownerReply !== null || record.repliedAt !== null ? { supersededReply: record.ownerReply, supersededRepliedAt: record.repliedAt } : {};
      record.ownerReply = null; record.repliedAt = null; record.delivery = null;
      record.history.push({ at, actor: 'reader', action: 'wish_edited', title: record.title, ...superseded });
      await this.store.save(next);
      this.state = next;
      return this._publicWish(record);
    });
  }

  async withdrawWish(id) {
    return this.serial.run(async () => {
      const index = this._wishIndex(id);
      const current = this.state.wishes[index];
      if (current.status === 'fulfilled') throw new WishError('这张心愿已经实现，不能撤回；不想要那本书可以单独从书架移走。');
      if (current.status === 'withdrawn') throw new WishError('这张心愿已经撤回过了。');
      const at = timestamp(this.now);
      const next = copy(this.state);
      let record = next.wishes[index];
      record.status = 'withdrawn'; record.closedAt = at; record.updatedAt = at;
      if (record.delivery?.kind === 'github-txt' && record.delivery.state === 'downloading') {
        record.delivery = { ...record.delivery, state: 'cancelled', cancelledAt: at };
      }
      record.history.push({ at, actor: 'reader', action: 'wish_withdrawn' });
      // 撤回的灰卡最多留最近十张，自动挤掉最旧的；不设后台定时任务。
      const withdrawn = next.wishes.filter(item => item.status === 'withdrawn')
        .sort((a, b) => (Date.parse(b.closedAt) - Date.parse(a.closedAt)) || (b.history.at(-1).at.localeCompare(a.history.at(-1).at)) || b.id.localeCompare(a.id));
      const dropped = new Set(withdrawn.slice(MAX_WITHDRAWN_WISHES).map(item => item.id));
      if (dropped.size) next.wishes = next.wishes.filter(item => !dropped.has(item.id));
      await this.store.save(next);
      this.state = next;
      return this._publicWish(record);
    });
  }

  async respondToWish(id, input = {}) {
    return this.serial.run(async () => {
      const index = this._wishIndex(id);
      const current = this.state.wishes[index];
      if (current.status === 'withdrawn') throw new WishError('她已经撤回这张心愿，灰卡只读，不用再回应了。');
      const hasStatus = input?.status !== undefined && input?.status !== null;
      if (hasStatus && !['accepted', 'deferred'].includes(input.status)) throw new ValidationError('心愿只能标成先收下或这次先不找。');
      if (!hasStatus && input?.reply === undefined) throw new ValidationError('这次要保存回复，还是标成收下或先放着？');
      if (current.status === 'fulfilled' && hasStatus) throw new WishError('这张心愿已经实现并入柜，不能再改回先放着；留言文字仍然可以改。');
      const reply = input?.reply === undefined ? current.ownerReply : optionalText(input.reply, '给她的回复', 1000);
      const nextStatus = hasStatus ? input.status : current.status;
      const replyChanged = input?.reply !== undefined && (reply || null) !== current.ownerReply;
      const statusChanged = hasStatus && nextStatus !== current.status;
      if (!replyChanged && !statusChanged) return this._publicWish(current);
      const at = timestamp(this.now);
      const next = copy(this.state);
      const record = next.wishes[index];
      record.status = nextStatus;
      if (hasStatus && (statusChanged || record.respondedAt === null)) record.respondedAt = at;
      if (replyChanged) { record.ownerReply = reply || null; record.repliedAt = at; }
      record.updatedAt = at;
      record.history.push({ at, actor: 'owner', action: statusChanged ? 'owner_responded_wish' : 'owner_updated_wish_reply', ...(hasStatus ? { status: nextStatus } : {}) });
      await this.store.save(next);
      this.state = next;
      return this._publicWish(record);
    });
  }

  async clearWithdrawnWishes({ confirm } = {}) {
    if (confirm !== true) throw new ValidationError('清空已撤愿的记录需要确认一次。');
    return this.serial.run(async () => {
      const removed = this.state.wishes.filter(item => item.status === 'withdrawn').length;
      if (!removed) return { removed: 0 };
      const next = copy(this.state);
      next.wishes = next.wishes.filter(item => item.status !== 'withdrawn');
      await this.store.save(next);
      this.state = next;
      return { removed };
    });
  }

  async fulfillWishWithLocal(id, input = {}) {
    return this.serial.run(async () => {
      const index = this._wishIndex(id);
      const current = this.state.wishes[index];
      if (!['awaiting_owner', 'accepted', 'deferred'].includes(current.status)) throw new WishError(current.status === 'fulfilled' ? '这张心愿已经实现并附了书，不会换成另一份。' : '她已经撤回这张心愿，不能再附版本。');
      if (current.delivery?.state === 'downloading') throw new WishError('这张心愿正在从 GitHub 下载版本，不用同时再附本机文件。');
      const imported = await this._importLocalTxtUnlocked(input);
      try {
        const at = timestamp(this.now);
        const next = copy(this.state);
        const record = next.wishes[index];
        if (record.status !== current.status || record.attached !== null || record.delivery?.state === 'downloading') throw new WishError('这张心愿在附版本时状态变了，先刷新再看；刚加的副本已撤回。');
        const attached = { kind: 'local-txt', state: 'installed', bookId: imported.book.id, bookTitle: imported.book.title, fileName: imported.book.source.locator.relativePath, bytes: imported.bytes, chars: imported.chars, attachedAt: at };
        record.status = 'fulfilled'; record.closedAt = at; record.updatedAt = at; record.attached = attached; record.delivery = attached;
        record.history.push({ at, actor: 'owner', action: 'owner_attached_wish_local', bookId: imported.book.id });
        await this.store.save(next);
        this.state = next;
        return { wish: copy(record), book: copy(imported.book) };
      } catch (error) {
        await unlink(path.join(this.libraryDir, imported.book.source.locator.relativePath)).catch(() => {});
        if (error instanceof BookcaseError) throw error;
        throw new WishError('TXT 已经读进来了，但书柜没把心愿实现状态记下来；刚新增的副本已撤回，可以重试。', 'WISH_FAILED');
      }
    });
  }

  async beginWishGithubTransfer(id, urlText) {
    return this.serial.run(async () => {
      const index = this._wishIndex(id);
      const current = this.state.wishes[index];
      if (!['awaiting_owner', 'accepted', 'deferred'].includes(current.status)) throw new WishError(current.status === 'fulfilled' ? '这张心愿已经实现并附了书，不会换成另一份。' : '她已经撤回这张心愿，不能再用它下载。');
      if (current.delivery?.state === 'downloading') throw new WishError('这张心愿已经在下载版本了，不用重复点；等这次完成或失败。');
      const source = inspectGitHubTextUrl(optionalText(urlText, '可读 TXT 的 GitHub 链接', 4096));
      const at = timestamp(this.now);
      const attemptId = `wish-github-${randomUUID()}`;
      const next = copy(this.state);
      const record = next.wishes[index];
      record.delivery = { kind: 'github-txt', state: 'downloading', attemptId, startedAt: at, fileName: source.fileName, url: source.sourceUrl, rawUrl: source.rawUrl, wishRevision: record.revision ?? 1 };
      record.history.push({ at, actor: 'owner', action: 'owner_attached_wish_github_started', attemptId });
      await this.store.save(next);
      this.state = next;
      return { record: copy(record), source };
    });
  }

  async failWishGithubTransfer(id, attemptId, error) {
    return this.serial.run(async () => {
      const index = this._wishIndex(id);
      const current = this.state.wishes[index];
      if (current.delivery?.kind !== 'github-txt' || current.delivery.attemptId !== attemptId || current.delivery.state !== 'downloading') return copy(current);
      const at = timestamp(this.now);
      const message = String(error?.message || '从 GitHub 下载版本没有成功').replace(/\s+/gu, ' ').trim().slice(0, 320);
      const next = copy(this.state);
      const record = next.wishes[index];
      record.delivery = { ...record.delivery, state: 'failed', failedAt: at, error: message };
      record.updatedAt = at;
      record.history.push({ at, actor: 'owner', action: 'wish_download_failed', attemptId, error: message });
      await this.store.save(next);
      this.state = next;
      return copy(record);
    });
  }

  async completeWishGithubTransfer(id, attemptId, file) {
    return this.serial.run(async () => {
      const index = this._wishIndex(id);
      const current = this.state.wishes[index];
      if (current.delivery?.kind !== 'github-txt' || current.delivery?.attemptId !== attemptId || current.delivery?.state !== 'downloading'
        || (current.delivery.wishRevision ?? 1) !== (current.revision ?? 1)) {
        throw new WishError('这张心愿的状态已经变了，这次下载没有加入书柜，也不会实现这张卡。');
      }
      if (!['awaiting_owner', 'accepted', 'deferred'].includes(current.status)) throw new WishError('这张心愿已经被撤回或实现，这次下载不会加入书柜。');
      let installed;
      try { installed = await installTxtToLibrary({ libraryDir: this.libraryDir, fileNameHint: file.fileName, text: file.text }); }
      catch (error) { if (error instanceof ImportError) throw error; throw new ImportError('文件下载和校验成功了，但保存到书柜目录时失败，没有加入书柜；可以重试。'); }
      try {
        const listed = await this.books();
        const book = listed.find(item => item.source?.locator?.relativePath === installed.fileName);
        if (!book) throw new ImportError('版本已经下载到书柜目录，但书架暂时没认出来；这次新增的副本已撤回，可以重试。');
        const at = timestamp(this.now);
        const next = copy(this.state);
        const record = next.wishes[index];
        const attached = {
          kind: 'github-txt', state: 'installed', attemptId, startedAt: current.delivery.startedAt, bookId: book.id,
          bookTitle: installed.title, fileName: installed.fileName, bytes: installed.bytes, chars: installed.chars,
          sourceUrl: file.sourceUrl, rawUrl: file.rawUrl, attachedAt: at,
        };
        record.status = 'fulfilled'; record.closedAt = at; record.updatedAt = at; record.attached = attached; record.delivery = attached;
        record.history.push({ at, actor: 'owner', action: 'owner_attached_wish_github', attemptId, bookId: book.id });
        await this.store.save(next);
        this.state = next;
        return copy(record);
      } catch (error) {
        await unlink(installed.path).catch(() => {});
        if (error instanceof ImportError) throw error;
        throw new WishError('版本下载成功了，但书柜没把心愿实现状态记下来；刚新增的副本已撤回，可以重试。', 'WISH_FAILED');
      }
    });
  }

  // —— 她的私人读书小记：只有她本人能写、改、删，主人侧只读。只写书柜自己的状态，不碰理解账或云端。 ——
  _noteIndex(id) {
    const index = this.state.notes.findIndex(note => note.id === id);
    if (index < 0) throw new NoteNotFoundError(String(id ?? ''));
    return index;
  }

  _publicNote(record, available = null) {
    const note = copy(record);
    if (available) note.bookAvailable = available.has(record.bookId);
    return note;
  }

  async listNotes() {
    return this.serial.run(async () => {
      const available = new Set((await this.books()).map(book => book.id));
      return this.state.notes.map(note => this._publicNote(note, available));
    });
  }

  /** 把感想钉在她刚读完（或刚重读）的那一段；只能新增，不碰原文、书签或后台账。 */
  async createReflection(input = {}) {
    return this.serial.run(async () => {
      const { body } = normalizeNoteBody(input.text, 'reflection');
      let last = this.state.lastRead;
      if (!last) throw new NoteError('还没有刚读完的一段可以写感想；先用 read 读一段，或 reread_last 重读旧段。');
      if (input.book !== undefined && input.book !== null && String(input.book).trim() !== '') {
        const requested = await this.resolveBook(String(input.book));
        if (requested.id !== last.bookId) throw new NoteError('感想系在读完后那一段上；现在只能写刚读完或刚重读的那段。想写这本，就用 read 或 reread_last 再读到它。');
      }
      const progress = this.state.books[last.bookId];
      const book = (await this.books()).find(item => item.id === last.bookId);
      if (!progress || !book) throw new NoteError('刚读的那一段现在不在可读的原书里，没法把新感想钉上去；以前的笔记仍可管理。');
      const { text, version } = await this.registry.load(book, this.context);
      const validPassage = typeof last.version === 'string' && version === last.version && version === progress.version
        && Number.isInteger(last.startOffset) && Number.isInteger(last.endOffset) && last.startOffset >= 0 && last.endOffset > last.startOffset
        && last.endOffset <= text.length && isCodePointBoundary(text, last.startOffset) && isCodePointBoundary(text, last.endOffset)
        && progress.offset >= last.endOffset && hashText(text.slice(last.startOffset, last.endOffset)) === last.excerptHash;
      if (!validPassage) throw new NoteError('原书内容或这一段的位置变了，没法核对刚读完的那一段；这次没有保存。重读确认后再写。');
      const count = this.state.notes.filter(note => note.kind === 'reflection' && note.bookId === book.id
        && note.version === version && note.startOffset === last.startOffset && note.endOffset === last.endOffset).length;
      if (count >= MAX_NOTES_PER_PASSAGE) {
        throw new NoteError(`这一段已经留了 ${MAX_NOTES_PER_PASSAGE} 条感想，满了。系统不会自动挤掉旧念头；想再写，先用 action=note_edit 改一条，或用 action=note_delete 删一条腾位置。`);
      }
      const at = timestamp(this.now);
      const record = {
        id: `note-${this.makeId()}`, kind: 'reflection', bookId: book.id, bookTitle: book.title, body,
        createdAt: at, updatedAt: at, version, startOffset: last.startOffset, endOffset: last.endOffset,
        context: tailContext(text, last.endOffset),
      };
      const next = copy(this.state);
      next.notes.push(record);
      await this.store.save(next);
      this.state = next;
      return this._publicNote(record, new Set([book.id]));
    });
  }

  /** 摘原书已经读到的一句原话，核对、定位到完整句子，再附上她自己的短批注。 */
  async createAnnotation(input = {}) {
    return this.serial.run(async () => {
      const { body } = normalizeNoteBody(input.text, 'annotation');
      const quote = normalizeNoteQuote(input.quote);
      let book;
      if (input.book !== undefined && input.book !== null && String(input.book).trim() !== '') book = await this.resolveBook(String(input.book));
      else {
        if (!this.state.currentBookId) throw new NoteError('还没有正在读的书可以核对原句；先读到想批注的句子，再来写批注。');
        book = (await this.books()).find(item => item.id === this.state.currentBookId);
        if (!book) throw new NoteError('当前这本原书不在书柜里，没法核对原句。');
      }
      const progress = this.state.books[book.id];
      if (!progress || progress.charsRead <= 0 || progress.offset <= 0) throw new NoteError('这本书还没有已读内容可以核对；先真的读到想批注的句子，再来写批注。');
      const { text, version } = await this.registry.load(book, this.context);
      if (progress.version !== version || !isCodePointBoundary(text, progress.offset) || anchorAt(text, progress.offset) !== progress.anchor) {
        throw new NoteError('原书内容或书签位置变了，没法核对已读范围；这次没有保存批注，先重新读一段再试。');
      }
      const anchor = locateAnnotationAnchor(text, progress.offset, quote);
      const count = this.state.notes.filter(note => note.kind === 'annotation' && note.bookId === book.id && note.version === version
        && note.sentenceStart === anchor.sentenceStart && note.sentenceEnd === anchor.sentenceEnd).length;
      if (count >= MAX_NOTES_PER_SENTENCE) {
        throw new NoteError(`这一句已经写满 ${MAX_NOTES_PER_SENTENCE} 条批注了，不会自动挤掉旧的那条。想再写，先用 action=note_edit 改一条，或用 action=note_delete 删一条腾位置。`);
      }
      const at = timestamp(this.now);
      const record = { id: `note-${this.makeId()}`, kind: 'annotation', bookId: book.id, bookTitle: book.title, body, createdAt: at, updatedAt: at, version, ...anchor };
      const next = copy(this.state);
      next.notes.push(record);
      await this.store.save(next);
      this.state = next;
      return this._publicNote(record, new Set([book.id]));
    });
  }

  /** 她改自己的笔记：只覆盖当前版本，不留旧稿历史。批注重新摘句时也重新对原文和名额。 */
  async editNote(id, input = {}) {
    return this.serial.run(async () => {
      const index = this._noteIndex(id);
      const current = this.state.notes[index];
      if (input?.text === undefined && input?.quote === undefined) throw new ValidationError('这次要改哪样？感想或批注正文用 text；批注要换原句再加 quote。');
      if (input?.quote !== undefined && current.kind !== 'annotation') throw new ValidationError('段末感想系在整段后面，没有钉原句可以改；只改正文就好。');
      if (input?.text !== undefined) normalizeNoteBody(input.text, current.kind);
      if (input?.quote !== undefined) normalizeNoteQuote(input.quote);
      const next = copy(this.state);
      const record = next.notes[index];
      let changed = false;
      if (input?.text !== undefined) {
        const nextBody = input.text.replace(/\r\n?/g, '\n').trim();
        if (nextBody !== record.body) { record.body = nextBody; changed = true; }
      }
      if (input?.quote !== undefined) {
        const nextQuote = normalizeNoteQuote(input.quote);
        if (nextQuote !== record.quoteText) {
          const book = await this.books().then(items => items.find(item => item.id === record.bookId)).catch(() => null);
          if (!book) throw new NoteError('原书现在不在书柜里，没法重新核对摘句；批注文字仍可改，想换原句可以先恢复原书。');
          const progress = this.state.books[record.bookId];
          if (!progress || progress.version !== record.version || progress.charsRead <= 0) throw new NoteError('原书版本或阅读位置变了，没法重新核对摘句；这次没有改，批注文字仍可改。');
          const { text, version } = await this.registry.load(book, this.context);
          if (version !== record.version || !isCodePointBoundary(text, progress.offset) || anchorAt(text, progress.offset) !== progress.anchor) {
            throw new NoteError('原书内容或书签位置变了，没法重新核对摘句；这次没有改，批注文字仍可改。');
          }
          const anchor = locateAnnotationAnchor(text, progress.offset, nextQuote);
          const moved = anchor.sentenceStart !== record.sentenceStart || anchor.sentenceEnd !== record.sentenceEnd;
          if (moved) {
            const others = next.notes.filter(note => note.id !== record.id && note.kind === 'annotation' && note.bookId === record.bookId
              && note.version === version && note.sentenceStart === anchor.sentenceStart && note.sentenceEnd === anchor.sentenceEnd).length;
            if (others >= MAX_NOTES_PER_SENTENCE) throw new NoteError(`想改钉的那一句已经写满 ${MAX_NOTES_PER_SENTENCE} 条批注了，不能再添；先改或删那一句的一条腾位置。这次没有改。`);
          }
          Object.assign(record, anchor, { version });
          changed = true;
        }
      }
      if (!changed) return this._publicNote(current, new Set((await this.books()).map(book => book.id)));
      record.updatedAt = timestamp(this.now);
      await this.store.save(next);
      this.state = next;
      return this._publicNote(record, new Set((await this.books()).map(book => book.id)));
    });
  }

  /** 真删除：记录整条从书柜状态移除，不留正文、旧稿、恢复副本或墓碑。 */
  async deleteNote(id) {
    return this.serial.run(async () => {
      const index = this._noteIndex(id);
      const record = this.state.notes[index];
      const next = copy(this.state);
      next.notes.splice(index, 1);
      await this.store.save(next);
      this.state = next;
      return { deleted: true, id: record.id, kind: record.kind };
    });
  }

  /** 重读到这一段时把她自己写过的旧话交还给她；只读状态，不写进度也不触发任何模型。 */
  notesForPassage({ bookId, version, startOffset, endOffset }) {
    const notes = this.state.notes.filter(note => note.bookId === bookId && note.version === version);
    const reflections = notes.filter(note => note.kind === 'reflection' && note.startOffset === startOffset && note.endOffset === endOffset);
    const annotations = notes.filter(note => note.kind === 'annotation' && note.sentenceEnd > startOffset && note.sentenceStart < endOffset);
    return { reflections: copy(reflections), annotations: copy(annotations) };
  }

  // —— 藏书回收站：只操作书柜自己的副本、进度和伴随记忆；最初导入的源文件永远不会经过这里 ——
  async _detachMemory(bookId) {
    if (this.memoryHooks?.detachBook) return this.memoryHooks.detachBook(bookId);
    try {
      const store = new ReadingMemoryStore(this.dataDir);
      const memory = validateReadingMemory(await store.load());
      const entry = memory.books[bookId];
      if (!entry) return null;
      const next = copy(memory);
      delete next.books[bookId];
      await store.save(next);
      return copy(entry);
    } catch (error) { throw new TrashError('这本书的伴读记忆暂时取不出来，藏书没有删；请稍后重试。', 'TRASH_FAILED'); }
  }

  async _restoreMemory(bookId, entry) {
    if (!entry) return;
    try {
      if (this.memoryHooks?.restoreBook) { await this.memoryHooks.restoreBook(bookId, entry); return; }
      const store = new ReadingMemoryStore(this.dataDir);
      const memory = validateReadingMemory(await store.load());
      if (memory.books[bookId]) throw new TrashError('这本书已经有一份新的伴读记忆，不能用回收站里的旧账覆盖。');
      const next = copy(memory);
      next.books[bookId] = copy(entry);
      validateReadingMemory(next);
      await store.save(next);
    } catch (error) {
      if (error instanceof TrashError) throw error;
      throw new TrashError('伴读记忆暂时不能放回书柜，恢复没有完成。', 'TRASH_FAILED');
    }
  }

  _publicTrash(record) {
    return {
      id: record.id, bookId: record.bookId, title: record.title, fileName: record.fileName,
      bytes: record.bytes, trashedAt: record.trashedAt,
      bookmark: record.progress ? { charsRead: record.progress.charsRead, version: record.progress.version, updatedAt: record.progress.updatedAt ?? null } : null,
      memory: record.memory ? {
        hadLedger: Boolean(record.memory.ledger), notes: Array.isArray(record.memory.notes) ? record.memory.notes.length : 0,
        pending: Array.isArray(record.memory.pending) ? record.memory.pending.length : 0,
      } : null,
    };
  }

  async listTrash() {
    const items = copy(this.state.trash ?? []).map(record => this._publicTrash(record));
    items.sort((a, b) => String(b.trashedAt).localeCompare(String(a.trashedAt)) || a.id.localeCompare(b.id));
    return { items, count: items.length };
  }

  async trashBook(bookId, confirmation = {}) {
    return this.serial.run(async () => {
      if (confirmation?.confirm !== true) throw new ValidationError('移出藏书前需要再确认一次。');
      const id = typeof bookId === 'string' ? bookId.trim() : '';
      if (!id) throw new ValidationError('要移出哪一本书，需要书籍编号。');
      const books = await this.books();
      const book = books.find(item => item.id === id);
      if (!book) {
        if ((this.state.trash ?? []).some(item => item.bookId === id)) throw new TrashError('这本书已经在回收站里了。');
        throw new BookNotFoundError(id);
      }
      const fileName = book.source?.locator?.relativePath;
      if (book.source?.kind !== 'local-txt' || typeof fileName !== 'string' || !fileName || path.basename(fileName) !== fileName) {
        throw new TrashError('这本书不是书柜自己的本地 TXT 副本，暂时不能移入回收站。');
      }
      if ((this.state.trash ?? []).some(item => item.id && item.bookId === id)) throw new TrashError('这本书已经在回收站里了。');
      const sourcePath = path.join(this.libraryDir, fileName);
      let bytes;
      try { bytes = (await stat(sourcePath)).size; }
      catch { throw new TrashError('这本书的本地副本暂时读不到，没有移入回收站。'); }
      const progress = this.state.books[id] ? copy(this.state.books[id]) : null;
      const wasCurrent = this.state.currentBookId === id;
      const removedLastRead = this.state.lastRead?.bookId === id ? copy(this.state.lastRead) : null;
      const trashId = `trash-${randomUUID()}`;
      const itemDir = path.join(this.trashDir, trashId);
      const storedPath = path.join(itemDir, 'book.txt');
      let memory = null;
      try { memory = await this._detachMemory(id); }
      catch (error) {
        if (error instanceof TrashError) throw error;
        throw new TrashError('这本书的伴读记忆暂时取不出来，藏书没有删；请稍后重试。', 'TRASH_FAILED');
      }
      let moved = false;
      try {
        await mkdir(this.trashDir, { recursive: true });
        await mkdir(itemDir, { recursive: false });
        await moveFileExclusive(sourcePath, storedPath);
        moved = true;
        const at = timestamp(this.now);
        const record = { id: trashId, bookId: id, title: book.title, fileName, bytes, trashedAt: at, wasCurrent, progress, lastRead: removedLastRead, memory };
        const next = copy(this.state);
        next.trash = [...(next.trash ?? []), record];
        delete next.books[id];
        if (wasCurrent) next.currentBookId = null;
        if (removedLastRead) next.lastRead = null;
        await this.store.save(next);
        this.state = next;
        return { record: this._publicTrash(record), clearedCurrent: wasCurrent, currentBookId: next.currentBookId };
      } catch (error) {
        if (moved) {
          try { await moveFileExclusive(storedPath, sourcePath); moved = false; }
          catch { throw new TrashError('移出藏书时出了错，副本暂时留在书柜的回收站目录里；没有丢文件，请先不要重复删除并告诉我。', 'TRASH_FAILED'); }
        }
        if (!moved) await rm(itemDir, { recursive: true, force: true }).catch(() => {});
        if (memory) {
          try { await this._restoreMemory(id, memory); }
          catch { throw new TrashError('藏书没有删，但它的伴读记忆暂时没能放回；请重启书柜让我恢复。', 'TRASH_FAILED'); }
        }
        if (error instanceof BookcaseError) throw error;
        throw new TrashError('这次没能把藏书移入回收站，书和书签都还在书架上；请稍后重试。', 'TRASH_FAILED');
      }
    });
  }

  async restoreTrash(trashId) {
    return this.serial.run(async () => {
      const index = (this.state.trash ?? []).findIndex(item => item.id === trashId);
      if (index < 0) throw new TrashError('回收站里找不到这本书，可能已经恢复或清空了。');
      const record = this.state.trash[index];
      const fileName = record.fileName;
      if (typeof fileName !== 'string' || !fileName || path.basename(fileName) !== fileName || fileName === '.' || fileName === '..') throw new TrashError('回收站记录的文件名无效，没有恢复。', 'TRASH_FAILED');
      const targetPath = path.join(this.libraryDir, fileName);
      const storedPath = path.join(this.trashDir, record.id, 'book.txt');
      if (await this.books().then(books => books.some(book => book.id === record.bookId)) || await exists(targetPath)) {
        throw new TrashError('书架的原位置已经有同名或同一本书了；先处理那本，再恢复这一本，不会覆盖。');
      }
      if (!await exists(storedPath)) throw new TrashError('回收站里的 TXT 副本找不到了，暂时不能恢复。', 'TRASH_FAILED');
      try { await this._restoreMemory(record.bookId, record.memory); }
      catch (error) {
        if (error instanceof TrashError) throw error;
        throw new TrashError('伴读记忆暂时不能放回；回收站里的东西没动，请稍后重试。', 'TRASH_FAILED');
      }
      let moved = false;
      try {
        await mkdir(this.libraryDir, { recursive: true });
        await moveFileExclusive(storedPath, targetPath);
        moved = true;
        const next = copy(this.state);
        if (record.progress !== null) next.books[record.bookId] = copy(record.progress);
        if (record.wasCurrent && next.currentBookId === null) next.currentBookId = record.bookId;
        if (record.lastRead !== null && next.lastRead === null) next.lastRead = copy(record.lastRead);
        next.trash = next.trash.filter(item => item.id !== trashId);
        await this.store.save(next);
        this.state = next;
        await rm(path.join(this.trashDir, record.id), { recursive: true, force: true }).catch(() => {});
        return { restored: true, bookId: record.bookId, title: record.title, bookmarkRestored: Boolean(record.progress), memoryRestored: Boolean(record.memory), currentBookId: next.currentBookId };
      } catch (error) {
        if (moved) await moveFileExclusive(targetPath, storedPath).catch(() => {});
        await this._detachMemory(record.bookId).catch(() => {});
        if (error instanceof BookcaseError) throw error;
        throw new TrashError('这次没能把书恢复到书架，回收站里的副本还在；请稍后重试。', 'TRASH_FAILED');
      }
    });
  }

  async purgeTrash(trashId, confirmation = {}) {
    return this.serial.run(async () => {
      if (confirmation?.confirm !== true) throw new ValidationError('永久删除不能撤回，需要再确认一次。');
      const record = (this.state.trash ?? []).find(item => item.id === trashId);
      if (!record) throw new TrashError('回收站里找不到这本书，可能已经恢复或清空了。');
      await rm(path.join(this.trashDir, record.id), { recursive: true, force: true });
      try {
        const next = copy(this.state);
        next.trash = (next.trash ?? []).filter(item => item.id !== trashId);
        await this.store.save(next);
        this.state = next;
      } catch { throw new TrashError('副本已经清掉，但回收站账目没更新；请再点一次清空来收尾。', 'TRASH_FAILED'); }
      return { removed: 1, title: record.title, id: trashId };
    });
  }

  async emptyTrash(confirmation = {}) {
    return this.serial.run(async () => {
      if (confirmation?.confirm !== true) throw new ValidationError('清空回收站后不能恢复，需要再确认一次。');
      const records = copy(this.state.trash ?? []);
      if (!records.length) return { removed: 0 };
      // 只删书柜自己管理的回收站根目录里的条目；不跟随任何外来路径。
      for (const record of records) await rm(path.join(this.trashDir, record.id), { recursive: true, force: true });
      try {
        const next = copy(this.state);
        next.trash = [];
        await this.store.save(next);
        this.state = next;
      } catch { throw new TrashError('回收站里的副本已经清掉，但账目还没更新；请再点一次清空来收尾。', 'TRASH_FAILED'); }
      return { removed: records.length };
    });
  }

  async recordRecommendation(input = {}) {
    return this.serial.run(async () => {
      const rawTitle = optionalText(input.title, '书名', 300);
      const urlText = optionalText(input.url, '网址', 4096);
      const note = optionalText(input.note, '备注', 2000);
      const bookQuery = typeof input.book === 'string' ? input.book.trim() : '';
      if (!rawTitle && !urlText && !bookQuery) throw new ValidationError('推荐至少要有书名、网址或书架里的书');
      let title = rawTitle;
      let reference;
      if (urlText) {
        let parsed;
        try { parsed = new URL(urlText); } catch { throw new ValidationError('网址格式不对'); }
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new ValidationError('只收 http 或 https 网址');
        reference = { kind: 'external-url', url: parsed.href };
        if (!title) title = parsed.hostname;
      } else if (input.book !== undefined && input.book !== null && String(input.book).trim()) {
        const book = await this.resolveBook(String(input.book));
        reference = { kind: 'local-book', bookId: book.id };
        if (!title) title = book.title;
      } else {
        reference = { kind: 'title-only' };
      }
      let id;
      for (let attempt = 0; attempt < 5; attempt++) {
        id = `rec-${this.makeId()}`;
        if (!this.state.recommendations.some(item => item.id === id)) break;
        id = null;
      }
      if (!id) throw new Error('生成推荐编号时连续碰撞');
      const at = timestamp(this.now);
      const record = {
        id, title: title || urlText, reference, note: note || null, status: 'awaiting_response',
        recommendedAt: at, respondedAt: null, decidedAt: null,
        history: [{ at, actor: 'reader', action: 'recorded_owner_recommendation', ...(note ? { note } : {}) }],
      };
      const next = copy(this.state);
      next.recommendations.push(record);
      await this.store.save(next);
      this.state = next;
      return copy(record);
    });
  }

  async respondRecommendation(id, interested) {
    if (typeof interested !== 'boolean') throw new ValidationError('表态必须明确是感兴趣还是不感兴趣');
    return this.serial.run(async () => {
      const index = this.state.recommendations.findIndex(item => item.id === id);
      if (index < 0) throw new RecommendationNotFoundError(id);
      const current = this.state.recommendations[index];
      if (!['awaiting_response', 'interested', 'not_interested'].includes(current.status)) {
        throw new InvalidTransitionError('这条推荐已经不由她改状态了');
      }
      const desired = interested ? 'interested' : 'not_interested';
      if (current.status === desired) return copy(current);
      const at = timestamp(this.now);
      const next = copy(this.state);
      const record = next.recommendations[index];
      record.status = desired;
      record.respondedAt = at;
      record.history.push({ at, actor: 'reader', action: interested ? 'expressed_interest' : 'declined_interest' });
      await this.store.save(next);
      this.state = next;
      return copy(record);
    });
  }

  async ownerDecision(id, decision) {
    return this.serial.run(async () => {
      const index = this.state.recommendations.findIndex(item => item.id === id);
      if (index < 0) throw new RecommendationNotFoundError(id);
      const current = this.state.recommendations[index];
      if (decision === 'approve' && current.status !== 'interested') {
        throw new InvalidTransitionError('只有她明确感兴趣且还没处理的推荐，你才能同意她读');
      }
      if (decision === 'decline' && !['awaiting_response', 'interested'].includes(current.status)) {
        throw new InvalidTransitionError('这条推荐现在不能改成不同意');
      }
      if (decision === 'revoke' && current.status !== 'approved') {
        throw new InvalidTransitionError('只有已经同意的推荐才能撤回');
      }
      if (decision === 'revoke' && current.delivery?.state === 'installed') {
        throw new InvalidTransitionError('这本已经从 GitHub 加入本地书架，不能再通过撤回推荐收回；这条操作没有改状态');
      }
      const at = timestamp(this.now);
      const status = { approve: 'approved', decline: 'declined', revoke: 'revoked' }[decision];
      const next = copy(this.state);
      const record = next.recommendations[index];
      record.status = status;
      record.decidedAt = at;
      record.history.push({ at, actor: 'owner', action: `owner_${decision}` });
      await this.store.save(next);
      this.state = next;
      return copy(record);
    });
  }

  isApprovedForReading(id) {
    const record = this.state.recommendations.find(item => item.id === id);
    if (!record) throw new RecommendationNotFoundError(id);
    return record.status === 'approved';
  }
}

/**
 * 打开一个独立书柜。进度、原文读取和推荐只碰传入的数据目录与书目目录。
 * 只有显式交入云端 analyst 时才启用额外阅读账；它写自己的文件，不改书签。不加载世界或 DSH 模块。
 */
export async function openBookcase(options = {}) {
  const {
    libraryDir, dataDir, now = () => new Date(), makeId = () => randomUUID(), segment = {},
    analyst = null, continuityUnavailable = null, reentryGapMs = DEFAULT_REENTRY_GAP_MS,
    logger = console, fetchImpl = globalThis.fetch, downloadTimeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  } = options;
  if (typeof libraryDir !== 'string' || !libraryDir.trim()) throw new TypeError('libraryDir 不能为空');
  if (typeof dataDir !== 'string' || !dataDir.trim()) throw new TypeError('dataDir 不能为空');
  if (!Number.isFinite(reentryGapMs) || reentryGapMs < 0) throw new TypeError('reentryGapMs 不合理');
  const normalizedSegment = normalizeSegmentOptions(segment);
  const store = new StateStore(dataDir);
  const state = await store.load();
  const registry = new SourceRegistry([new LocalTxtSource()]);
  const core = new BookcaseCore({ libraryDir, dataDir, store, registry, state, segment: normalizedSegment, now, makeId });
  try { await core.recoverInterruptedTransfers(); }
  catch (error) { if (typeof logger?.warn === 'function') logger.warn(`[dsh-bookcase] 上次中断的 GitHub 下载状态没能整理：${error?.message || error}`); }

  let continuity = null;
  let continuityWarning = continuityUnavailable ? String(continuityUnavailable) : null;
  let seedNotes = [];
  try {
    const existingMemory = validateReadingMemory(await new ReadingMemoryStore(dataDir).load());
    seedNotes = Object.values(existingMemory.books).flatMap(entry => entry.notes);
  } catch { /* 旧阅读账读不了时不拿它猜花费；预算账仍独立可用。 */ }
  const budgetFile = path.join(dataDir, 'bookcase-budget.json');
  let budget;
  try { budget = await BookcaseBudget.open({ file: budgetFile, now, seedNotes }); }
  catch (error) {
    budget = new BookcaseBudget({
      file: budgetFile, now, state: freshBudget(now()), safeMode: true,
      warning: `预算账文件暂时读不了，云端整理先停手，避免漏记花费；原文照常。${error?.message || error}`,
    });
  }
  if (analyst) {
    try {
      continuity = await ReadingContinuity.open({
        dataDir, analyst, budget, now, logger,
        getSource: async bookId => {
          const book = (await core.books()).find(item => item.id === bookId);
          if (!book) throw new BookNotFoundError(bookId);
          const loaded = await core.registry.load(book, core.context);
          return { title: book.title, text: loaded.text, version: loaded.version };
        },
      });
    } catch (error) {
      continuityWarning = '辅助阅读账暂时打不开，原文和书签照常可用。';
      if (typeof logger?.warn === 'function') logger.warn(`[dsh-bookcase] ${continuityWarning}${error?.message || error}`);
    }
  }
  if (continuity) core.memoryHooks = {
    detachBook: bookId => continuity.detachBook(bookId),
    restoreBook: (bookId, entry) => continuity.restoreBook(bookId, entry),
  };

  const newestTime = () => {
    const value = core.now();
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) throw new TypeError('时间源返回了无效时间');
    return date.getTime();
  };

  // 新功能上线前这本书已有进度时，第一次再读/主动接回先补记上一条已读原文；不是迁移旧书柜历史。
  const ensureLastReadBackfill = async (bookId, lastRead, expectedVersion, startNow) => {
    if (!continuity || !lastRead || lastRead.bookId !== bookId || lastRead.version !== expectedVersion
      || !lastRead.excerptHash || !Number.isInteger(lastRead.startOffset) || !Number.isInteger(lastRead.endOffset)) return;
    const snap = continuity.snapshotFor(bookId);
    if (snap.ledger || snap.pendingCount > 0) return;
    try {
      await continuity.enqueue({
        bookId, startOffset: lastRead.startOffset, endOffset: lastRead.endOffset,
        version: lastRead.version, excerptHash: lastRead.excerptHash, at: lastRead.at,
      });
      if (startNow) continuity.kick();
    } catch (error) {
      if (typeof logger?.warn === 'function') logger.warn(`[dsh-bookcase] 上次已读段的阅读账没能排上：${error?.message || error}`);
    }
  };

  // 她这一侧：能读、能重看、能取自己的辅助阅读账、能登记推荐和表态；没有任何批准入口。
  const reader = Object.freeze({
    listBooks: async () => copy(await core.books()),
    shelf: async () => core.shelf(),
    readNext: async ({ book } = {}) => {
      const result = await core.readNext(book);
      if (!result.progressed) return result;
      const previousTime = Date.parse(result.previousReadAt ?? '');
      const reentering = result.previousChars > 0 && Number.isFinite(previousTime) && newestTime() - previousTime >= reentryGapMs;
      let context = null;
      if (continuity && reentering) {
        // 只等并补这次新段之前已有的旧账；此时新段尚未入队，不会把还没读的内容当“前情”讲给她。
        await continuity.waitForIdle();
        await ensureLastReadBackfill(result.book.id, result.previousLastRead, result.version, true);
        if (continuity.hasPending()) { await continuity.kick(); await continuity.waitForIdle(); }
        context = continuity.continuityFor(result.book.id, result.previousTail);
      }
      const priorStillPending = Boolean(continuity && reentering && continuity.hasPending());
      let enqueueWarning = null;
      if (continuity) {
        try {
          if (!reentering) await ensureLastReadBackfill(result.book.id, result.previousLastRead, result.version, false);
          await continuity.enqueue({
            bookId: result.book.id,
            startOffset: result.previousOffset,
            endOffset: result.endOffset,
            version: result.version,
            excerptHash: hashText(result.text),
            at: result.readAt,
          });
          if (!priorStillPending) continuity.kick();
        } catch (error) {
          enqueueWarning = '这一段的辅助阅读账没能排上；原文已经读到，书签也已保存，旧账下次再补。';
          if (typeof logger?.warn === 'function') logger.warn(`[dsh-bookcase] ${enqueueWarning}${error?.message || error}`);
        }
      }
      const { previousOffset, previousReadAt, previousTail, previousChars, version, endOffset, readAt, previousLastRead, ...visible } = result;
      const passageNotes = core.notesForPassage({ bookId: result.book.id, version, startOffset: result.previousOffset, endOffset: result.endOffset });
      return {
        ...visible,
        ...passageNotes,
        ...(context ? { continuity: context } : {}),
        ...(continuityWarning || enqueueWarning ? { continuityWarning: enqueueWarning || continuityWarning } : {}),
      };
    },
    rereadLast: async () => {
      const result = await core.rereadLast();
      const passageNotes = core.notesForPassage({ bookId: result.book.id, version: result.version, startOffset: result.startOffset, endOffset: result.endOffset });
      return { ...result, ...passageNotes };
    },
    resumeReading: async ({ book } = {}) => {
      const result = await core.resumeInfo(book);
      if (!result.hasRead || !continuity) {
        if (!result.hasRead) return result;
        return {
          ...result,
          ...(continuityWarning ? {
            continuityWarning,
            continuity: { status: 'unavailable', ledger: null, pendingCount: 0, lastError: continuityWarning, rawTail: result.previousTail },
          } : {}),
        };
      }
      await ensureLastReadBackfill(result.book.id, result.lastRead, result.version, true);
      if (continuity.hasPending()) { await continuity.kick(); await continuity.waitForIdle(); }
      return { ...result, continuity: continuity.continuityFor(result.book.id, result.previousTail) };
    },
    recommendations: async () => core.listRecommendations(),
    recordRecommendation: async input => core.recordRecommendation(input),
    respondRecommendation: async (id, interested) => core.respondRecommendation(id, interested),
    // 她只能写、改、撤自己的心愿和查看回应；状态、留言、附书和清空历史都只在主人侧。
    wishes: async () => core.listWishes(),
    writeWish: async input => core.createWish(input),
    editWish: async (id, input) => core.editWish(id, input),
    withdrawWish: async id => core.withdrawWish(id),
    // 她的私房小笔记：只有她能写、看、改、删；主人侧只提供 listNotes 只读。
    notes: async () => core.listNotes(),
    reflect: async input => core.createReflection(input),
    annotate: async input => core.createAnnotation(input),
    editNote: async (id, input) => core.editNote(id, input),
    deleteNote: async id => core.deleteNote(id),
  });

  // 你这一侧：只有书柜页面能用。开关与推荐审批都在这里，不放进 reader。
  const owner = Object.freeze({
    shelf: async () => core.shelf(),
    recommendations: async () => core.listRecommendations(),
    setReadingEnabled: async enabled => core.setReadingEnabled(enabled),
    approveRecommendation: async id => {
      const initial = core.listRecommendations().find(item => item.id === id);
      if (!initial) throw new RecommendationNotFoundError(id);
      if (initial.reference?.kind !== 'external-url') return core.ownerDecision(id, 'approve');
      const started = await core.beginGithubTransfer(id);
      const attemptId = started.delivery.attemptId;
      const markFailed = async error => {
        try { await core.failGithubTransfer(id, attemptId, error); }
        catch (saveError) { if (typeof logger?.warn === 'function') logger.warn(`[dsh-bookcase] GitHub 下载失败状态没记上：${saveError?.message || saveError}`); }
      };
      let file;
      try { file = await downloadGitHubTxt(started.reference.url, { fetchImpl, timeoutMs: downloadTimeoutMs }); }
      catch (error) {
        await markFailed(error);
        if (error instanceof ImportError) throw error;
        throw new ImportError('从 GitHub 下载没有成功，没有加入书柜；可以稍后重试。');
      }
      try { return await core.completeGithubTransfer(id, attemptId, file); }
      catch (error) {
        if (!(error instanceof InvalidTransitionError)) await markFailed(error);
        throw error;
      }
    },
    declineRecommendation: async id => core.ownerDecision(id, 'decline'),
    revokeRecommendation: async id => core.ownerDecision(id, 'revoke'),
    isApprovedForReading: async id => core.isApprovedForReading(id),
    readBook: async (bookId, options) => core.readOwnerPage(bookId, options),
    listNotes: async () => core.listNotes(),
    importLocalTxt: async input => core.importLocalTxt(input),
    listWishes: async () => core.listWishes(),
    respondWish: async (id, input) => core.respondToWish(id, input),
    clearWithdrawnWishes: async confirmation => core.clearWithdrawnWishes(confirmation),
    attachLocalToWish: async (id, input) => core.fulfillWishWithLocal(id, input),
    attachGithubToWish: async (id, url) => {
      const started = await core.beginWishGithubTransfer(id, url);
      const attemptId = started.record.delivery.attemptId;
      const markFailed = async error => {
        try { await core.failWishGithubTransfer(id, attemptId, error); }
        catch (saveError) { if (typeof logger?.warn === 'function') logger.warn(`[dsh-bookcase] 心愿附版本失败状态没记上：${saveError?.message || saveError}`); }
      };
      let file;
      try { file = await downloadGitHubTxt(started.source.sourceUrl, { fetchImpl, timeoutMs: downloadTimeoutMs }); }
      catch (error) {
        await markFailed(error);
        if (error instanceof ImportError) throw error;
        throw new ImportError('从这个 GitHub 地址下载没有成功，没有加入书柜，心愿也没变；可以检查链接后重试。');
      }
      try { return await core.completeWishGithubTransfer(id, attemptId, file); }
      catch (error) {
        await markFailed(error);
        throw error;
      }
    },
    listTrash: async () => core.listTrash(),
    trashBook: async (bookId, confirmation) => core.trashBook(bookId, confirmation),
    restoreTrash: async trashId => core.restoreTrash(trashId),
    purgeTrash: async (trashId, confirmation) => core.purgeTrash(trashId, confirmation),
    emptyTrash: async confirmation => core.emptyTrash(confirmation),
    budgetStatus: async () => budget.snapshot(),
    setDailyBudget: async value => budget.setDaily(value),
    readingMemory: async () => continuity
      ? { available: true, ...continuity.snapshot() }
      : { available: false, error: continuityWarning || '辅助阅读账没有启用。', schemaVersion: 1, books: {} },
  });

  return Object.freeze({
    reader, owner, budget,
    ...(continuity ? { continuity } : {}),
    close: async () => { if (continuity) await continuity.close(); await budget.close(); },
  });
}
