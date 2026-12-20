/** 外部 TXT 入库只接受普通 UTF-8 文本；下载不携带账号、Cookie、令牌，也不走模型或第三方解析器。 */
import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import { copyFile, link, mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ImportError, UnsupportedSourceError } from './errors.js';
import { normalizePlainText } from './sources/local-txt.js';
import { countCodePoints } from './text.js';

export const MAX_BOOK_BYTES = 32 * 1024 * 1024;
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 20_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const GITHUB_HOSTS = new Set(['github.com', 'raw.githubusercontent.com']);
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000E-\u001F\u007F]/u;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,98})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * 只认单个公开 TXT 文件：github.com 的文件页（blob 或 raw）与 raw.githubusercontent.com 直链。
 * 不把仓库首页、目录、issue、release、gist 或任意代理地址猜成书；所有下载请求固定回到 GitHub 官方主机。
 */
export function inspectGitHubTextUrl(input) {
  if (typeof input !== 'string' || !input.trim()) throw new UnsupportedSourceError('GitHub 链接不能为空');
  let parsed;
  try { parsed = new URL(input.trim()); } catch { throw new UnsupportedSourceError('这个 GitHub 链接格式不对'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
    throw new UnsupportedSourceError('只支持 GitHub 的公开 HTTPS 链接，不带账号、口令或自定义端口');
  }
  const host = parsed.hostname.toLowerCase();
  if (!GITHUB_HOSTS.has(host)) throw new UnsupportedSourceError('现在只能从 github.com 或 raw.githubusercontent.com 的公开 TXT 文件链接入柜');
  let parts;
  try {
    parts = parsed.pathname.split('/').slice(1).map(part => decodeURIComponent(part));
  } catch { throw new UnsupportedSourceError('GitHub 链接里的路径编码不对'); }
  if (!parts.length || parts.some(part => !part || part === '.' || part === '..' || /[\\/\u0000-\u001f\u007f]/u.test(part))) {
    throw new UnsupportedSourceError('这不是一个有效的 GitHub 文件路径');
  }
  const [owner, repo] = parts;
  if (!OWNER_RE.test(owner ?? '') || !REPO_RE.test(repo ?? '') || repo === '.' || repo === '..') {
    throw new UnsupportedSourceError('GitHub 仓库或用户名不对');
  }
  let rest;
  if (host === 'github.com') {
    if (!['blob', 'raw'].includes(parts[2]) || parts.length < 5) throw new UnsupportedSourceError('请发 GitHub 上某一个 TXT 文件的链接，不是仓库首页或文件夹');
    rest = parts.slice(3);
  } else {
    if (parts.length < 4) throw new UnsupportedSourceError('这不是一个有效的 GitHub 原始文件链接');
    rest = parts.slice(2);
  }
  const fileName = rest.at(-1);
  if (!/\.txt$/i.test(fileName) || fileName.length <= 4) throw new UnsupportedSourceError('这条链接指向的不是 .txt 文件；第一版只收单个 TXT');
  const rawPath = [owner, repo, ...rest].map(encodeURIComponent).join('/');
  return { supported: true, provider: 'github-txt', owner, repo, fileName, rawUrl: `https://raw.githubusercontent.com/${rawPath}`, sourceUrl: parsed.href };
}

export function isGitHubTxtUrl(input) {
  try { inspectGitHubTextUrl(input); return true; } catch { return false; }
}

function bytesOf(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  if (ArrayBuffer.isView(input)) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError('TXT 内容必须是字节');
}

/** 严格 UTF-8 解码、拒绝空文本与二进制控制字符；返回与本地书源相同的规范化正文。 */
export function decodeTxtBytes(input, { maxBytes = MAX_BOOK_BYTES } = {}) {
  const bytes = bytesOf(input);
  if (!bytes.length) throw new ImportError('这个 TXT 是空的，没有可读正文，所以没有加入书柜。');
  if (bytes.length > maxBytes) throw new ImportError(`这个文件太大了，单本上限 ${Math.floor(maxBytes / 1024 / 1024)} MB；没有加入书柜。`);
  let decoded;
  try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new ImportError('这个文件不是有效的 UTF-8 TXT，可能用了别的编码或其实是二进制文件；没有加入书柜。'); }
  const text = normalizePlainText(decoded);
  if (!text.trim()) throw new ImportError('这个 TXT 里只有空白，没有可读正文；没有加入书柜。');
  if (CONTROL_CHARS.test(text)) throw new ImportError('这个文件夹着二进制或控制字符，不像是普通 TXT；没有加入书柜。');
  return { text, originalBytes: bytes.length, bytes: Buffer.byteLength(text, 'utf8') };
}

function looksLikeHtml(text) {
  return /^\s*(?:<!doctype\s+html\b|<html[\s>])/i.test(text.slice(0, 4096));
}

function looksLikeLfsPointer(text) {
  const head = text.slice(0, 512);
  return /^version https:\/\/git-lfs\.github\.com\/spec\/v1\s*$/m.test(head) && /^oid sha256:[0-9a-f]{64}\s*$/m.test(head) && /^size \d+\s*$/m.test(head);
}

async function readResponseBytes(response, maxBytes) {
  const contentType = String(response.headers?.get?.('content-type') ?? '').trim();
  if (!/^(text\/plain|application\/octet-stream)(?:\s*;|$)/i.test(contentType)) {
    try { await response.body?.cancel?.(); } catch { /* 只丢弃响应，不读入正文 */ }
    throw new ImportError('GitHub 回来的不是普通 TXT，可能是错误网页或别的文件；没有加入书柜。');
  }
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    try { await response.body?.cancel?.(); } catch { /* 不读超限内容 */ }
    throw new ImportError(`GitHub 上的文件超过 ${Math.floor(maxBytes / 1024 / 1024)} MB 上限；没有下载入柜。`);
  }
  if (!response.body) throw new ImportError('GitHub 回来了空响应，没有拿到 TXT；可以稍后重试。');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    const part = Buffer.from(chunk);
    size += part.length;
    if (size > maxBytes) throw new ImportError(`GitHub 上的文件超过 ${Math.floor(maxBytes / 1024 / 1024)} MB 上限；没有下载入柜。`);
    chunks.push(part);
  }
  return Buffer.concat(chunks, size);
}

/** 下载一次 GitHub 公开文件到内存并校验；不落半成品，不碰书柜状态。调用者负责在审批时保存与入账。 */
export async function downloadGitHubTxt(url, {
  fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS, maxBytes = MAX_BOOK_BYTES,
} = {}) {
  const target = inspectGitHubTextUrl(url);
  if (typeof fetchImpl !== 'function') throw new ImportError('书柜的 GitHub 下载器现在不可用；没有加入书柜。');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('timeoutMs 必须大于 0');
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  timer.unref?.();
  let current = target.rawUrl;
  try {
    for (let hop = 0; hop <= 3; hop++) {
      const response = await fetchImpl(current, {
        method: 'GET', redirect: 'manual', signal: controller.signal,
        headers: { Accept: 'text/plain, application/octet-stream;q=0.9', 'User-Agent': 'dsh-bookcase/0.1' },
      });
      if (REDIRECTS.has(response.status)) {
        if (hop === 3) throw new ImportError('GitHub 重定向次数太多，没有下载入柜；可以稍后重试。');
        const location = response.headers?.get?.('location');
        try { await response.body?.cancel?.(); } catch { /* 重定向不读正文 */ }
        if (!location) throw new ImportError('GitHub 返回了没有目标的跳转，没有下载入柜。');
        let next;
        try { next = new URL(location, current); } catch { throw new ImportError('GitHub 返回了无效跳转，没有下载入柜。'); }
        if (next.protocol !== 'https:' || next.username || next.password || next.port || !GITHUB_HOSTS.has(next.hostname.toLowerCase())) {
          throw new ImportError('GitHub 想把下载转到未允许的地址，书柜没有跟过去。');
        }
        current = next.href;
        continue;
      }
      if (response.status === 404 || response.status === 401) throw new ImportError('GitHub 上找不到这个文件，或仓库不是公开的；没有下载入柜。');
      if (response.status === 403 || response.status === 429) throw new ImportError('GitHub 暂时拒绝访问或限流了，过一会儿再试；没有下载入柜。');
      if (response.status !== 200) throw new ImportError(`GitHub 返回了 HTTP ${response.status}，没有下载入柜；可以稍后重试。`);
      const rawBytes = await readResponseBytes(response, maxBytes);
      const decoded = decodeTxtBytes(rawBytes, { maxBytes });
      if (looksLikeLfsPointer(decoded.text)) throw new ImportError('这个 GitHub 文件是 Git LFS 指针，不是书的正文；书柜不能拿它当书，没有加入书架。');
      if (looksLikeHtml(decoded.text)) throw new ImportError('GitHub 回来的是网页而不是 TXT 正文；没有加入书柜。');
      return { ...decoded, rawUrl: target.rawUrl, sourceUrl: target.sourceUrl, finalUrl: current, fileName: target.fileName };
    }
    throw new ImportError('GitHub 下载没有完成；可以稍后重试。');
  } catch (error) {
    if (error instanceof ImportError) throw error;
    if (timedOut) throw new ImportError('从 GitHub 下载超时了，没有加入书柜；可以稍后重试。');
    throw new ImportError('从 GitHub 下载中断了，没拿到完整 TXT，没有加入书柜；可以稍后重试。');
  } finally { clearTimeout(timer); }
}

function safeStem(hint) {
  let stem = String(hint ?? '').normalize('NFC').replace(/\.txt$/i, '');
  stem = stem.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/gu, ' ').replace(/\s+/gu, ' ').replace(/^[. ]+|[. ]+$/gu, '');
  if (!stem) stem = '未命名';
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:$|\.)/i.test(stem)) stem = `书_${stem}`;
  const chars = [...stem];
  if (chars.length > 100) stem = chars.slice(0, 100).join('').replace(/[. ]+$/gu, '') || '未命名';
  return stem;
}

/**
 * 先在书库目录写完整临时文件，再用硬链接以独占方式命名，绝不覆盖已有 TXT。
 * 调用者拿到 path/fileName 后若状态落盘失败，应 unlink(path) 回滚这次新增。
 */
export async function installTxtToLibrary({ libraryDir, fileNameHint, text }) {
  if (typeof libraryDir !== 'string' || !libraryDir.trim()) throw new TypeError('libraryDir 不能为空');
  if (typeof text !== 'string' || !text.trim()) throw new ImportError('没有可保存的正文，没有加入书柜。');
  const payload = Buffer.from(text, 'utf8');
  if (payload.length > MAX_BOOK_BYTES) throw new ImportError('正文超过单本上限，没有加入书柜。');
  const root = path.resolve(libraryDir);
  await mkdir(root, { recursive: true });
  const stem = safeStem(fileNameHint);
  const temp = path.join(root, `.bookcase-import-${process.pid}-${randomUUID()}.tmp`);
  await writeFile(temp, payload, { encoding: 'utf8', flag: 'wx' });
  let installed = null;
  try {
    for (let serial = 1; serial <= 999; serial++) {
      const fileName = serial === 1 ? `${stem}.txt` : `${stem} (${serial}).txt`;
      const target = path.join(root, fileName);
      if (path.dirname(target) !== root || Buffer.byteLength(fileName) > 240) throw new ImportError('这个书名太长，保存后的文件名放不下；没有加入书柜。');
      try { await link(temp, target); installed = { fileName, title: fileName.slice(0, -4), path: target }; break; }
      catch (error) {
        if (error?.code === 'EEXIST') continue;
        if (['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'EXDEV'].includes(error?.code)) {
          try { await copyFile(temp, target, fsConstants.COPYFILE_EXCL); installed = { fileName, title: fileName.slice(0, -4), path: target }; break; }
          catch (copyError) { if (copyError?.code === 'EEXIST') continue; throw copyError; }
        }
        throw error;
      }
    }
    if (!installed) throw new ImportError('同名书已经太多了，换一个文件名再导入；没有加入书柜。');
    return { ...installed, bytes: payload.length, chars: countCodePoints(text) };
  } finally { await unlink(temp).catch(() => {}); }
}
