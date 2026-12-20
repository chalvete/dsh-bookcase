import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { BookNotFoundError, ValidationError } from '../errors.js';
import { BookSourceAdapter } from './contract.js';

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');

export function normalizePlainText(text) {
  return (text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text).replace(/\r\n?/g, '\n');
}

/** 第一版唯一实际启用的书源：只列出指定目录顶层的 UTF-8 .txt，原文件只读。 */
export class LocalTxtSource extends BookSourceAdapter {
  get kind() { return 'local-txt'; }

  async list({ libraryDir }) {
    let entries;
    try {
      entries = await readdir(libraryDir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
    return entries
      .filter(entry => entry.isFile() && /\.txt$/i.test(entry.name))
      .map(entry => {
        const rel = entry.name.normalize('NFC');
        const title = entry.name.replace(/\.txt$/i, '');
        return {
          id: `local-txt:${sha256(rel).slice(0, 20)}`,
          title,
          source: { kind: this.kind, locator: { relativePath: entry.name } },
          format: 'text/plain; charset=utf-8',
        };
      })
      .sort((a, b) => a.title < b.title ? -1 : a.title > b.title ? 1 : 0);
  }

  async load(book, { libraryDir }) {
    if (book?.source?.kind !== this.kind || typeof book.source.locator?.relativePath !== 'string') {
      throw new ValidationError('不是本地 TXT 书源能读取的书目');
    }
    const name = book.source.locator.relativePath;
    if (!name || path.basename(name) !== name || name === '.' || name === '..') {
      throw new BookNotFoundError(book.title ?? name);
    }
    const target = path.resolve(libraryDir, name);
    const root = path.resolve(libraryDir);
    if (path.dirname(target) !== root) throw new BookNotFoundError(book.title ?? name);
    let bytes;
    try {
      bytes = await readFile(target);
    } catch (error) {
      if (error?.code === 'ENOENT') throw new BookNotFoundError(book.title ?? name);
      throw error;
    }
    let decoded;
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new ValidationError(`《${book.title}》不是有效的 UTF-8 文本`);
    }
    const text = normalizePlainText(decoded);
    return { text, version: sha256(text) };
  }
}
