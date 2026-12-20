/**
 * 主人翻阅原文用的只读分页。它不读云端账、不写进度，也不生成新内容；
 * 书签只是把她已经保存的最后停点换算到当前页，方便在原文里看到。
 */
export const OWNER_PAGE_CHARS = 640;

function codeUnitWidth(text, index) {
  const current = text.charCodeAt(index);
  if (current >= 0xD800 && current <= 0xDBFF && index + 1 < text.length) {
    const next = text.charCodeAt(index + 1);
    if (next >= 0xDC00 && next <= 0xDFFF) return 2;
  }
  return 1;
}

/** 页码从 0 开始；有书签时打开到她最后读完的那一页，不向上多翻一页。 */
export function ownerBookmarkPage(charsRead, charsPerPage = OWNER_PAGE_CHARS) {
  if (!Number.isFinite(charsRead) || charsRead <= 0) return 0;
  return Math.max(0, Math.ceil(charsRead / charsPerPage) - 1);
}

/** 按 Unicode 码点取一页，返回 UTF-16 偏移范围供书签定位，不在代理对中间切字。 */
export function sliceOwnerPage(text, startChar, charsPerPage = OWNER_PAGE_CHARS) {
  let startOffset = 0;
  let consumed = 0;
  while (consumed < startChar && startOffset < text.length) {
    startOffset += codeUnitWidth(text, startOffset);
    consumed++;
  }
  let endOffset = startOffset;
  let count = 0;
  while (count < charsPerPage && endOffset < text.length) {
    endOffset += codeUnitWidth(text, endOffset);
    count++;
  }
  return { text: text.slice(startOffset, endOffset), startOffset, endOffset, startChar: consumed, endChar: consumed + count };
}
