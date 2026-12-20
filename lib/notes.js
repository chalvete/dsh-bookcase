/**
 * 她本人写的小笔记：只在本机核对原文、定位和计字。
 * 这里没有模型调用，也不读取/写入书柜后台的客观理解账。
 */
import { NoteAnchorError, ValidationError } from './errors.js';
import { countCodePoints } from './text.js';

export const MAX_REFLECTION_CHARS = 120;
export const MAX_ANNOTATION_CHARS = 60;
export const MAX_NOTE_QUOTE_CHARS = 240;
export const MAX_NOTES_PER_PASSAGE = 2;
export const MAX_NOTES_PER_SENTENCE = 2;
export const NOTE_CONTEXT_CHARS = 80;

/** 小笔记保留内文换行，去掉首尾空白；标点也按一个字符算。 */
export function normalizeNoteBody(value, kind) {
  const isReflection = kind === 'reflection';
  const label = isReflection ? '感想' : '批注';
  const max = isReflection ? MAX_REFLECTION_CHARS : MAX_ANNOTATION_CHARS;
  if (typeof value !== 'string') throw new ValidationError(`${label}必须是你自己写的文字。`);
  const body = value.replace(/\r\n?/g, '\n').trim();
  if (!body) throw new ValidationError(`${label}不能是空的；不想写就跳过。`);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(body)) throw new ValidationError(`${label}里有不能保存的控制字符。`);
  const count = countCodePoints(body);
  if (count > max) throw new ValidationError(`${label}是小笔记，每条最多 ${max} 字（标点也算）；这次有 ${count} 字，没有保存。`);
  return { body, count };
}

export function normalizeNoteQuote(value) {
  if (typeof value !== 'string') throw new ValidationError('批注要带上原书里的一句原话，一个字都不能自己改。');
  const quote = value.replace(/\r\n?/g, '\n').trim();
  if (!quote) throw new ValidationError('批注要带上原书里的一句原话；不摘原句的话，可以写进段末感想。');
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(quote)) throw new ValidationError('摘句里有不能保存的控制字符。');
  const count = countCodePoints(quote);
  if (count > MAX_NOTE_QUOTE_CHARS) throw new ValidationError(`摘句太长了，只带能认准原句的那一句或一小段，最多 ${MAX_NOTE_QUOTE_CHARS} 字。`);
  return quote;
}

const TERMINAL = new Set(['。', '！', '？', '!', '?', '．', '.']);
const CLOSERS = new Set(['”', '’', '」', '』', '）', ')', '】', '〕', '〉', '》', '」', '"', "'", '］', ']']);
const OPENERS = new Set(['“', '‘', '「', '『', '（', '(', '【', '〔', '〈', '《', '"', "'", '［', '[']);

function widthAt(text, i) {
  const a = text.charCodeAt(i);
  if (a >= 0xD800 && a <= 0xDBFF && i + 1 < text.length) {
    const b = text.charCodeAt(i + 1);
    if (b >= 0xDC00 && b <= 0xDFFF) return 2;
  }
  return 1;
}

function isSpace(ch) { return /\s/u.test(ch); }

/**
 * 只按原书标点/换行切成“完整句子”的稳定范围，不改写原文。
 * 句末的省略号也算收句；夹在句子中间作停顿的省略号不切，避免把一句拆碎。
 */
export function splitSentences(text) {
  if (typeof text !== 'string') return [];
  const out = [];
  let start = -1;
  let i = 0;
  const flush = (end, include = true) => {
    if (start < 0) return;
    let actualEnd = end;
    if (!include) {
      while (actualEnd > start && isSpace(text[actualEnd - 1])) actualEnd--;
    }
    if (actualEnd > start) out.push({ start, end: actualEnd, text: text.slice(start, actualEnd) });
    start = -1;
  };
  while (i < text.length) {
    const ch = text[i];
    const width = widthAt(text, i);
    if (ch === '\n' || ch === '\r') {
      flush(i, false);
      i += 1;
      continue;
    }
    if (start < 0) {
      if (isSpace(ch)) { i += width; continue; }
      start = i;
    }
    const isNumericPeriod = ch === '.' && i > start && /\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? '');
    if (TERMINAL.has(ch) && !isNumericPeriod) {
      let end = i + width;
      // 连着的句末标点一起收，例如“？！”、“……”。
      while (end < text.length) {
        const next = text[end];
        if (TERMINAL.has(next) && !(next === '.' && /\d/.test(text[end - 1] ?? '') && /\d/.test(text[end + 1] ?? ''))) end += 1;
        else if (next === '…') end += 1;
        else break;
      }
      while (end < text.length && CLOSERS.has(text[end])) end += 1;
      out.push({ start, end, text: text.slice(start, end) });
      start = -1;
      i = end;
      continue;
    }
    if (ch === '…') {
      let end = i + width;
      while (end < text.length && (text[end] === '…' || text[end] === '．')) end += 1;
      let afterClosers = end;
      while (afterClosers < text.length && CLOSERS.has(text[afterClosers])) afterClosers += 1;
      // 省略号后面如果是句末/闭引号/换行/文末，就是一句的收尾；如果紧接普通正文，只是句中停顿。
      const atBoundary = afterClosers >= text.length || text[afterClosers] === '\n' || text[afterClosers] === '\r' || TERMINAL.has(text[afterClosers]) || OPENERS.has(text[afterClosers]);
      if (atBoundary) {
        out.push({ start, end: afterClosers, text: text.slice(start, afterClosers) });
        start = -1; i = afterClosers; continue;
      }
    }
    i += width;
  }
  flush(text.length, false);
  return out;
}

/** 她只能批注已经读到的原书文字；返回完整句范围、原句和原摘录。 */
export function locateAnnotationAnchor(text, readEndOffset, quote) {
  if (!Number.isInteger(readEndOffset) || readEndOffset <= 0 || readEndOffset > text.length) {
    throw new NoteAnchorError('这本书还没有已读内容可以核对；先真的读到想批注的句子，再来写批注。');
  }
  const alreadyRead = text.slice(0, readEndOffset);
  const occurrences = [];
  let from = 0;
  while (from <= alreadyRead.length - quote.length) {
    const at = alreadyRead.indexOf(quote, from);
    if (at < 0) break;
    occurrences.push(at);
    from = at + 1;
  }
  if (!occurrences.length) throw new NoteAnchorError('已经读到的原文里没找到这段原话。只能批注已经读过的内容，摘句要一字不差；没读到就先继续读。');
  const sentences = splitSentences(text);
  const matched = new Map();
  for (const at of occurrences) {
    const end = at + quote.length;
    const sentence = sentences.find(item => at >= item.start && end <= item.end);
    if (!sentence) throw new NoteAnchorError('摘的这段原话跨了句子或落在句子外。批注只钉原书里的同一句，请只摘同一句中的原文，多摘几个字也可以。');
    matched.set(`${sentence.start}:${sentence.end}`, sentence);
  }
  if (matched.size !== 1) throw new NoteAnchorError('这段原话在已经读过的内容里出现了不止一处，我没法确定是哪一句；请多摘几个字把它认准。');
  const sentence = [...matched.values()][0];
  return { sentenceStart: sentence.start, sentenceEnd: sentence.end, sentenceText: sentence.text, quoteText: quote };
}

/** 留一小截原文在这里，只用于书被删后的小记还能认出“读到哪儿”；不是后台摘要。 */
export function tailContext(text, endOffset, maxChars = NOTE_CONTEXT_CHARS) {
  if (!Number.isInteger(endOffset) || endOffset <= 0) return '';
  const start = Math.max(0, endOffset - Math.max(16, maxChars) * 4);
  const all = [...text.slice(start, endOffset)];
  const chars = all.slice(-Math.max(16, maxChars));
  return (start > 0 || all.length > Math.max(16, maxChars) ? '……' : '') + chars.join('').trim();
}
