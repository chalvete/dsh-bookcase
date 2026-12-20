export class BookcaseError extends Error {
  constructor(message, code) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
  }
}

export class ImportError extends BookcaseError {
  constructor(message) { super(message, 'IMPORT_FAILED'); }
}

export class UnsupportedSourceError extends BookcaseError {
  constructor(message) { super(message, 'SOURCE_UNSUPPORTED'); }
}

export class ValidationError extends BookcaseError {
  constructor(message) { super(message, 'INVALID_INPUT'); }
}

export class ReadingPausedError extends BookcaseError {
  constructor() { super('读书现在关着，没有翻页，也没有动书签。', 'READING_PAUSED'); }
}

export class NoCurrentBookError extends BookcaseError {
  constructor() { super('还没有正在读的书；先告诉我要读哪一本。', 'NO_CURRENT_BOOK'); }
}

export class BookNotFoundError extends BookcaseError {
  constructor(query) { super(`书架里找不到「${query}」。`, 'BOOK_NOT_FOUND'); }
}

export class AmbiguousBookError extends BookcaseError {
  constructor(query, candidates) {
    super(`「${query}」对应不止一本书，请指定是哪一本：${candidates.map(x => x.title).join('；')}。`, 'AMBIGUOUS_BOOK');
    this.candidates = candidates;
  }
}

export class BookChangedError extends BookcaseError {
  constructor() { super('原书内容变过了，旧书签没有直接套用；这次没有返回正文，也没有推进书签。', 'BOOK_CHANGED'); }
}

export class BookmarkInvalidError extends BookcaseError {
  constructor(reason = '书签位置无效') { super(`${reason}；这次没有返回正文，也没有推进书签。`, 'BOOKMARK_INVALID'); }
}

export class NoLastReadingError extends BookcaseError {
  constructor() { super('还没有上一段可重看。', 'NO_LAST_READING'); }
}

export class RecommendationNotFoundError extends BookcaseError {
  constructor(id) { super(`推荐收件箱里没有编号 ${id}。`, 'RECOMMENDATION_NOT_FOUND'); }
}

export class InvalidTransitionError extends BookcaseError {
  constructor(message) { super(message, 'INVALID_RECOMMENDATION_TRANSITION'); }
}

export class TrashError extends BookcaseError {
  constructor(message, code = 'TRASH_CONFLICT') { super(message, code); }
}

export class WishError extends BookcaseError {
  constructor(message, code = 'WISH_CONFLICT') { super(message, code); }
}

export class WishNotFoundError extends BookcaseError {
  constructor(id) { super(`心愿卡里找不到编号 ${id}。`, 'WISH_NOT_FOUND'); }
}

export class NoteError extends BookcaseError {
  constructor(message, code = 'NOTE_CONFLICT') { super(message, code); }
}

export class NoteNotFoundError extends BookcaseError {
  constructor(id) { super(`她的读书小记里找不到编号 ${id}。`, 'NOTE_NOT_FOUND'); }
}

export class NoteAnchorError extends BookcaseError {
  constructor(message) { super(message, 'NOTE_ANCHOR'); }
}

export class StateCorruptError extends BookcaseError {
  constructor(detail) { super(`书柜自己的状态文件读不了：${detail}`, 'STATE_CORRUPT'); }
}

export class BudgetExceededError extends BookcaseError {
  constructor(spent, daily) {
    const amount = Number(spent).toFixed(4).replace(/0+$/, '').replace(/\.$/, '') || '0';
    super(`今日书柜云端整理预算已到线（估算约 ¥${amount} / 每天额度 ¥${Number(daily).toFixed(2)}）；原文已经照常读到并保留书签，这段整理留待明天或调高额度再补。`, 'BUDGET_REACHED');
    this.spent = spent;
    this.daily = daily;
  }
}

export class SourceUnavailableError extends BookcaseError {
  constructor(kind) { super(`这种书源还没有接入：${kind}。`, 'SOURCE_UNAVAILABLE'); }
}
