import { SourceUnavailableError } from '../errors.js';
import { assertBookSourceAdapter } from './contract.js';

export class SourceRegistry {
  #adapters = new Map();

  constructor(adapters = []) {
    for (const adapter of adapters) this.add(adapter);
  }

  add(adapter) {
    assertBookSourceAdapter(adapter);
    if (this.#adapters.has(adapter.kind)) throw new Error(`书源重复：${adapter.kind}`);
    this.#adapters.set(adapter.kind, adapter);
    return this;
  }

  kinds() { return [...this.#adapters.keys()]; }

  async listAll(context) {
    const out = [];
    const ids = new Set();
    for (const adapter of this.#adapters.values()) {
      for (const book of await adapter.list(context)) {
        if (!book?.id || !book?.title || book?.source?.kind !== adapter.kind) {
          throw new TypeError(`书源 ${adapter.kind} 返回的书目字段不完整`);
        }
        if (ids.has(book.id)) throw new Error(`书源书目 id 重复：${book.id}`);
        ids.add(book.id);
        out.push(structuredClone(book));
      }
    }
    return out.sort((a, b) => a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1);
  }

  async load(book, context) {
    const adapter = this.#adapters.get(book?.source?.kind);
    if (!adapter) throw new SourceUnavailableError(book?.source?.kind);
    return adapter.load(book, context);
  }
}
