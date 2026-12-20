import { createHash } from 'node:crypto';
import { BookmarkInvalidError, ValidationError } from './errors.js';

export const DEFAULT_SEGMENT = Object.freeze({ target: 1200, max: 1500, min: 900 });

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function hashText(text) { return sha256(text); }

function codeUnitWidth(text, index) {
  const current = text.charCodeAt(index);
  if (current >= 0xD800 && current <= 0xDBFF && index + 1 < text.length) {
    const next = text.charCodeAt(index + 1);
    if (next >= 0xDC00 && next <= 0xDFFF) return 2;
  }
  return 1;
}

export function isCodePointBoundary(text, index) {
  if (!Number.isInteger(index) || index < 0 || index > text.length) return false;
  if (index === 0 || index === text.length) return true;
  const prev = text.charCodeAt(index - 1);
  const current = text.charCodeAt(index);
  return !(prev >= 0xD800 && prev <= 0xDBFF && current >= 0xDC00 && current <= 0xDFFF);
}

/** 数 Unicode 码点而不是 UTF-16 单元，避免把一个 emoji 算成两个字。 */
export function countCodePoints(text, start = 0, end = text.length) {
  let count = 0;
  for (let i = start; i < end; count++) {
    const width = codeUnitWidth(text, i);
    if (i + width > end) throw new BookmarkInvalidError('计数边界落在了一个字符中间');
    i += width;
  }
  return count;
}

export function normalizeSegmentOptions(options = {}) {
  const result = { ...DEFAULT_SEGMENT, ...options };
  for (const key of ['target', 'max', 'min']) {
    if (!Number.isInteger(result[key]) || result[key] <= 0) throw new ValidationError(`分段参数 ${key} 必须是正整数`);
  }
  if (result.min > result.target || result.target > result.max) {
    throw new ValidationError('分段参数必须满足 min ≤ target ≤ max');
  }
  return result;
}

/**
 * 从 start（UTF-16 下标，必须落在码点边界）取下一段。
 * 有余量时往 1200 字靠，在 [min,max] 里取最后一个换行作为自然段收尾；
 * 找不到就最多取 max 个码点，绝不切开代理对。
 */
export function nextFragment(text, start, options = {}) {
  const { target, max, min } = normalizeSegmentOptions(options);
  if (!isCodePointBoundary(text, start)) throw new BookmarkInvalidError('书签落在了一个字符中间');
  if (start === text.length) return { start, end: start, text: '', count: 0, finished: true };
  let i = start;
  let count = 0;
  let bestBreak = -1;
  let bestCount = 0;
  let bestDistance = Infinity;
  while (i < text.length && count < max) {
    i += codeUnitWidth(text, i);
    count++;
    if (count >= min && text.charCodeAt(i - 1) === 0x000A) {
      const distance = Math.abs(count - target);
      // 离预算一样近时取靠后的段落尾，多读一点而不切碎。
      if (distance <= bestDistance) {
        bestBreak = i;
        bestCount = count;
        bestDistance = distance;
      }
    }
  }
  if (i >= text.length) {
    return { start, end: i, text: text.slice(start, i), count, finished: true };
  }
  if (bestBreak > start) {
    return { start, end: bestBreak, text: text.slice(start, bestBreak), count: bestCount, finished: false };
  }
  return { start, end: i, text: text.slice(start, i), count, finished: false };
}

/** 校验书签有没有指着同一处文字：取书签后的前 64 个码点做锚。 */
export function anchorAt(text, offset, size = 64) {
  if (!isCodePointBoundary(text, offset)) throw new BookmarkInvalidError('书签落在了一个字符中间');
  let i = offset;
  let count = 0;
  while (i < text.length && count < size) {
    i += codeUnitWidth(text, i);
    count++;
  }
  return sha256(text.slice(offset, i));
}

/** 书名查询的宽松匹配：忽略标点和卷册前的说明性括号，但不替她猜上/下册。 */
export function searchKey(value) {
  return String(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/（[^）]*）|\([^)]*\)|【[^】]*】|\[[^\]]*\]/gu, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

export function compactKey(value) {
  return String(value)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}
