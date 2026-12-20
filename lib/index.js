export { openBookcase } from './bookcase.js';
export { createReaderToolSpec, READER_TOOL_NAME, READER_TOOL_ACTIONS } from './reader-tool.js';
export { createOwnerApiHandler, startOwnerApi, startBookcaseUi, OWNER_API_PREFIX, PAGE_PREFIX } from './owner-api.js';
export { BookSourceAdapter, assertBookSourceAdapter } from './sources/contract.js';
export { LocalTxtSource } from './sources/local-txt.js';
export { SourceRegistry } from './sources/registry.js';
export { StateStore, freshState, validateState } from './state-store.js';
export { ReadingMemoryStore, freshReadingMemory, validateReadingMemory, validateLedgerUpdate, MAX_PEOPLE } from './reading-memory.js';
export { OWNER_PAGE_CHARS, ownerBookmarkPage, sliceOwnerPage } from './owner-reader.js';
export {
  MAX_REFLECTION_CHARS, MAX_ANNOTATION_CHARS, MAX_NOTE_QUOTE_CHARS, MAX_NOTES_PER_PASSAGE, MAX_NOTES_PER_SENTENCE,
  splitSentences, locateAnnotationAnchor, normalizeNoteBody, normalizeNoteQuote,
} from './notes.js';
export { BookcaseBudget, budgetDay, isPeakPricing, priceBookcaseUsage, freshBudget, validateBudget } from './budget.js';
export { ReadingContinuity, DEFAULT_REENTRY_GAP_MS, LEDGER_PREVIOUS_TAIL_CHARS, tailBefore } from './continuity.js';
export { createCloudAnalyst, buildLedgerPrompt, parseLedgerResponse, DEFAULT_ANALYST_PROVIDER, DEFAULT_ANALYST_MODEL } from './cloud-analyst.js';
export {
  DEFAULT_SEGMENT, anchorAt, compactKey, countCodePoints, hashText, isCodePointBoundary,
  nextFragment, normalizeSegmentOptions, searchKey,
} from './text.js';
export {
  MAX_BOOK_BYTES, DEFAULT_DOWNLOAD_TIMEOUT_MS, inspectGitHubTextUrl, isGitHubTxtUrl,
  decodeTxtBytes, downloadGitHubTxt, installTxtToLibrary,
} from './book-intake.js';
export * from './errors.js';
