import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BookcaseError, ImportError, ValidationError } from './errors.js';
// 回收站只有主人接口能碰；读书工具不 import 这个文件。
import { MAX_BOOK_BYTES } from './book-intake.js';

export const OWNER_API_PREFIX = '/api/bookcase';
export const PAGE_PREFIX = '/bookcase';
const MAX_BODY_BYTES = 16 * 1024;
const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
const DEFAULT_PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PAGE_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
});
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self' http://127.0.0.1:* http://localhost:*; font-src 'self'; base-uri 'none'; form-action 'none'";

function sendText(res, status, text, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(text);
}

/** 静态页面只从固定目录取白名单类型文件；没有目录浏览、没有外部 CDN、没有内联脚本。 */
function createPageHandler(publicDir) {
  const root = path.resolve(publicDir);
  return async function pageHandler(req, res) {
    const method = req.method ?? 'GET';
    if (!['GET', 'HEAD'].includes(method)) {
      sendText(res, 405, '只允许 GET 或 HEAD。', { Allow: 'GET, HEAD' });
      return;
    }
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname); }
    catch { sendText(res, 400, '路径编码不对。'); return; }
    if (pathname === PAGE_PREFIX) {
      res.writeHead(302, { Location: `${PAGE_PREFIX}/`, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    if (!pathname.startsWith(`${PAGE_PREFIX}/`) || pathname.includes('\0')) {
      sendText(res, 404, '没有这个页面。');
      return;
    }
    let relative = pathname.slice(PAGE_PREFIX.length + 1);
    if (!relative) relative = 'index.html';
    if (relative.endsWith('/')) { sendText(res, 404, '没有这个页面。'); return; }
    const target = path.resolve(root, relative);
    if (!target.startsWith(`${root}${path.sep}`)) { sendText(res, 404, '没有这个页面。'); return; }
    let body;
    try { body = await readFile(target); }
    catch (error) {
      if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error?.code)) sendText(res, 404, '没有这个页面。');
      else sendText(res, 500, '页面暂时读不出来。');
      return;
    }
    const type = PAGE_TYPES[path.extname(target).toLowerCase()];
    if (!type) { sendText(res, 404, '没有这个页面。'); return; }
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': PAGE_CSP,
    });
    res.end(method === 'HEAD' ? undefined : body);
  };
}

function allowedOrigin(origin, extras) {
  if (!origin) return true; // Node 测试/curl 等同机非浏览器调用
  if (origin === 'null') return true; // Electron 从 file:// 等不透明来源发出的 Origin
  if (extras.has(origin)) return true;
  try {
    const url = new URL(origin);
    // DSH 原生窗口可能由 file://、app:// 等本地壳加载，这不是外部网站。
    // 普通网页只有 http/https 回环来源才放行，公网来源仍然拒绝。
    if (!['http:', 'https:'].includes(url.protocol)) return true;
    return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  } catch { return false; }
}

function sendJson(res, status, payload, origin = null) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (origin && allowedOrigin(origin, res.ownerExtras ?? new Set())) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers.Vary = 'Origin';
  }
  res.writeHead(status, headers);
  res.end(payload === undefined ? '' : JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new ValidationError('请求内容过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new ValidationError('请求体不是有效 JSON'); }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError('请求体必须是 JSON 对象');
  return value;
}

async function readRawBody(req, maxBytes) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) throw new ImportError(`这个文件超过 ${Math.floor(maxBytes / 1024 / 1024)} MB 上限；没有传进书柜。`);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new ImportError(`这个文件超过 ${Math.floor(maxBytes / 1024 / 1024)} MB 上限；没有传进书柜。`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function errorStatus(error) {
  if (error?.code === 'RECOMMENDATION_NOT_FOUND') return 404;
  if (error?.code === 'INVALID_RECOMMENDATION_TRANSITION') return 409;
  if (error?.code === 'TRASH_CONFLICT') return 409;
  if (error?.code === 'TRASH_FAILED') return 500;
  if (error?.code === 'WISH_NOT_FOUND') return 404;
  if (error?.code === 'WISH_CONFLICT') return 409;
  if (error?.code === 'WISH_FAILED') return 500;
  if (error?.code === 'NOTE_NOT_FOUND') return 404;
  if (error?.code === 'NOTE_CONFLICT') return 409;
  if (['IMPORT_FAILED', 'SOURCE_UNSUPPORTED', 'NOTE_ANCHOR'].includes(error?.code)) return 422;
  if (error instanceof BookcaseError) return 400;
  return 500;
}

/**
 * 书柜页面专用的主人 HTTP 接口。这里只返回 handler，不监听端口；
 * 真正随插件启动要等接线阶段单独批准。读书工具模块不 import 这个文件。
 */
export function createOwnerApiHandler(bookcase, options = {}) {
  if (!bookcase?.owner) throw new TypeError('需要由 openBookcase 返回的 owner');
  const { owner } = bookcase;
  const extras = new Set(options.allowedOrigins ?? []);
  const prefix = OWNER_API_PREFIX;

  return async function ownerApi(req, res) {
    res.ownerExtras = extras;
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : null;
    if (origin && !allowedOrigin(origin, extras)) {
      sendJson(res, 403, { ok: false, error: { code: 'ORIGIN_NOT_ALLOWED', message: '这个网页来源不能调用书柜主人接口。' } });
      return;
    }
    let hostname;
    try { hostname = new URL(`http://${req.headers.host}`).hostname; } catch { hostname = ''; }
    if (!LOOPBACK_NAMES.has(hostname)) {
      sendJson(res, 403, { ok: false, error: { code: 'HOST_NOT_ALLOWED', message: '书柜主人接口只接受本机地址。' } }, origin);
      return;
    }
    if (origin && allowedOrigin(origin, extras)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    const method = req.method ?? 'GET';
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin ?? 'null',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '0',
        Vary: 'Origin',
      });
      res.end();
      return;
    }
    let route;
    let requestUrl = null;
    try { requestUrl = new URL(req.url ?? '/', 'http://127.0.0.1'); route = requestUrl.pathname; } catch { route = ''; }
    if (!route.startsWith(`${prefix}/`)) {
      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '没有这个书柜接口。' } }, origin);
      return;
    }
    const leaf = route.slice(prefix.length + 1).replace(/\/+$/, '');
    try {
      if (method === 'GET') {
        if (leaf === 'health') return sendJson(res, 200, { ok: true, service: 'dsh-bookcase-owner' }, origin);
        if (leaf === 'shelf') return sendJson(res, 200, { ok: true, data: await owner.shelf() }, origin);
        if (leaf === 'recommendations') return sendJson(res, 200, { ok: true, data: await owner.recommendations() }, origin);
        if (leaf === 'wishes' && typeof owner.listWishes === 'function') return sendJson(res, 200, { ok: true, data: await owner.listWishes() }, origin);
        if (leaf === 'notes' && typeof owner.listNotes === 'function') return sendJson(res, 200, { ok: true, data: await owner.listNotes() }, origin);
        if (leaf === 'trash' && typeof owner.listTrash === 'function') return sendJson(res, 200, { ok: true, data: await owner.listTrash() }, origin);
        if (leaf === 'reading-memory' && typeof owner.readingMemory === 'function') return sendJson(res, 200, { ok: true, data: await owner.readingMemory() }, origin);
        if (leaf === 'budget' && typeof owner.budgetStatus === 'function') return sendJson(res, 200, { ok: true, data: await owner.budgetStatus() }, origin);
        const reading = /^reading\/([^/]+)$/.exec(leaf);
        if (reading && typeof owner.readBook === 'function') {
          let id;
          try { id = decodeURIComponent(reading[1]); } catch { throw new ValidationError('书柜编号编码不对'); }
          const rawPage = requestUrl?.searchParams.get('page');
          let page = null;
          if (rawPage !== null && rawPage !== undefined) {
            if (!/^(0|[1-9]\d*)$/.test(rawPage)) throw new ValidationError('页码必须是非负整数');
            page = Number(rawPage);
            if (!Number.isSafeInteger(page)) throw new ValidationError('页码太大了');
          }
          return sendJson(res, 200, { ok: true, data: await owner.readBook(id, { page }) }, origin);
        }
        sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '没有这个书柜查询接口。' } }, origin);
        return;
      }
      if (method === 'POST') {
        const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : '';
        if (leaf === 'import' && typeof owner.importLocalTxt === 'function') {
          if (!/^application\/octet-stream(?:\s*;|$)/i.test(contentType)) {
            sendJson(res, 415, { ok: false, error: { code: 'BINARY_REQUIRED', message: '本机 TXT 导入只接收 application/octet-stream 文件内容。' } }, origin);
            return;
          }
          const filename = requestUrl.searchParams.get('filename');
          if (!filename) throw new ValidationError('需要本机 TXT 的文件名');
          const bytes = await readRawBody(req, MAX_BOOK_BYTES);
          const data = await owner.importLocalTxt({ filename, bytes });
          return sendJson(res, 200, { ok: true, data }, origin);
        }
        const wishLocal = /^wishes\/([^/]+)\/attach-local$/.exec(leaf);
        if (wishLocal && typeof owner.attachLocalToWish === 'function') {
          if (!/^application\/octet-stream(?:\s*;|$)/i.test(contentType)) {
            sendJson(res, 415, { ok: false, error: { code: 'BINARY_REQUIRED', message: '给心愿附本机 TXT 只接收 application/octet-stream 文件内容。' } }, origin);
            return;
          }
          let id;
          try { id = decodeURIComponent(wishLocal[1]); } catch { throw new ValidationError('心愿编号编码不对'); }
          if (!/^wish-[0-9a-f-]{36}$/.test(id)) throw new ValidationError('心愿编号格式不对。');
          const filename = requestUrl.searchParams.get('filename');
          if (!filename) throw new ValidationError('需要本机 TXT 的文件名');
          const bytes = await readRawBody(req, MAX_BOOK_BYTES);
          const data = await owner.attachLocalToWish(id, { filename, bytes });
          return sendJson(res, 200, { ok: true, data }, origin);
        }
        if (!/^application\/json\b/i.test(contentType)) {
          sendJson(res, 415, { ok: false, error: { code: 'JSON_REQUIRED', message: '书柜主人接口只接收 application/json。' } }, origin);
          return;
        }
        const body = await readJsonBody(req);
        if (leaf === 'reading-enabled') {
          const data = await owner.setReadingEnabled(body.enabled);
          return sendJson(res, 200, { ok: true, data }, origin);
        }
        if (leaf === 'budget' && typeof owner.setDailyBudget === 'function') {
          const daily = body?.daily;
          if (daily !== null && (typeof daily !== 'number' || !Number.isFinite(daily) || daily < 0)) throw new ValidationError('每天额度必须是不小于 0 的数字，或留空表示不限');
          const data = await owner.setDailyBudget(daily === null ? null : daily);
          return sendJson(res, 200, { ok: true, data }, origin);
        }
        if (leaf === 'books/trash' && typeof owner.trashBook === 'function') {
          if (typeof body.bookId !== 'string' || !body.bookId.trim()) throw new ValidationError('要移出哪一本书，需要书籍编号。');
          if (body.confirm !== true) throw new ValidationError('移出藏书前需要再确认一次。');
          return sendJson(res, 200, { ok: true, data: await owner.trashBook(body.bookId, { confirm: true }) }, origin);
        }
        if (leaf === 'wishes/clear-withdrawn' && typeof owner.clearWithdrawnWishes === 'function') {
          if (body.confirm !== true) throw new ValidationError('清空已撤愿的记录需要再确认一次。');
          return sendJson(res, 200, { ok: true, data: await owner.clearWithdrawnWishes({ confirm: true }) }, origin);
        }
        const wishRespond = /^wishes\/([^/]+)\/respond$/.exec(leaf);
        if (wishRespond && typeof owner.respondWish === 'function') {
          let id;
          try { id = decodeURIComponent(wishRespond[1]); } catch { throw new ValidationError('心愿编号编码不对'); }
          if (!/^wish-[0-9a-f-]{36}$/.test(id)) throw new ValidationError('心愿编号格式不对。');
          const input = {};
          if (Object.hasOwn(body, 'status')) input.status = body.status;
          if (Object.hasOwn(body, 'reply')) input.reply = body.reply;
          return sendJson(res, 200, { ok: true, data: await owner.respondWish(id, input) }, origin);
        }
        const wishGithub = /^wishes\/([^/]+)\/attach-github$/.exec(leaf);
        if (wishGithub && typeof owner.attachGithubToWish === 'function') {
          let id;
          try { id = decodeURIComponent(wishGithub[1]); } catch { throw new ValidationError('心愿编号编码不对'); }
          if (!/^wish-[0-9a-f-]{36}$/.test(id)) throw new ValidationError('心愿编号格式不对。');
          if (typeof body.url !== 'string' || !body.url.trim()) throw new ValidationError('要附上哪个公开 GitHub TXT 版本，需要链接。');
          return sendJson(res, 200, { ok: true, data: await owner.attachGithubToWish(id, body.url) }, origin);
        }
        if (leaf === 'trash/empty' && typeof owner.emptyTrash === 'function') {
          if (body.confirm !== true) throw new ValidationError('清空回收站后不能恢复，需要再确认一次。');
          return sendJson(res, 200, { ok: true, data: await owner.emptyTrash({ confirm: true }) }, origin);
        }
        const trashMatch = /^trash\/([^/]+)\/(restore|purge)$/.exec(leaf);
        if (trashMatch && typeof owner.restoreTrash === 'function') {
          let id;
          try { id = decodeURIComponent(trashMatch[1]); } catch { throw new ValidationError('回收站编号编码不对'); }
          if (!/^trash-[0-9a-f-]{36}$/.test(id)) throw new ValidationError('回收站编号格式不对。');
          if (trashMatch[2] === 'restore') return sendJson(res, 200, { ok: true, data: await owner.restoreTrash(id) }, origin);
          if (body.confirm !== true) throw new ValidationError('永久删除不能撤回，需要再确认一次。');
          return sendJson(res, 200, { ok: true, data: await owner.purgeTrash(id, { confirm: true }) }, origin);
        }
        const match = /^recommendations\/([^/]+)\/(approve|decline|revoke)$/.exec(leaf);
        if (match) {
          let id;
          try { id = decodeURIComponent(match[1]); } catch { throw new ValidationError('推荐编号编码不对'); }
          const action = match[2];
          const data = action === 'approve' ? await owner.approveRecommendation(id)
            : action === 'decline' ? await owner.declineRecommendation(id) : await owner.revokeRecommendation(id);
          return sendJson(res, 200, { ok: true, data }, origin);
        }
        sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '没有这个书柜操作接口。' } }, origin);
        return;
      }
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '这个书柜接口不支持这种请求方法。' } }, origin);
    } catch (error) {
      const status = errorStatus(error);
      const code = error instanceof BookcaseError ? error.code : 'INTERNAL_ERROR';
      const message = error instanceof BookcaseError ? error.message : '书柜内部出错了，没有完成这次操作。';
      sendJson(res, status, { ok: false, error: { code, message } }, origin);
    }
  };
}

/** 只在调用它的进程里临时监听回环地址；不导出到读书工具，当前没有生产调用点。 */
export async function startOwnerApi(bookcase, options = {}) {
  const { port = 0, host = '127.0.0.1', allowedOrigins = [], publicDir = null } = options;
  if (!LOOPBACK_NAMES.has(host)) throw new ValidationError('书柜主人接口只能监听本机回环地址');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ValidationError('端口参数无效');
  const handler = createOwnerApiHandler(bookcase, { allowedOrigins });
  const page = publicDir ? createPageHandler(publicDir) : null;
  const server = http.createServer((req, res) => {
    let pathname = '';
    try { pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname; } catch { /* 交给 API 或静态处理器回 404 */ }
    const isApi = pathname === OWNER_API_PREFIX || pathname.startsWith(`${OWNER_API_PREFIX}/`);
    const chosen = page && !isApi ? page : handler;
    Promise.resolve(chosen(req, res)).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: { code: 'INTERNAL_ERROR', message: '书柜内部出错了。' } });
      else res.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const url = `http://${host}:${address.port}`;
  return {
    url, port: address.port, server,
    close: () => new Promise((resolve, reject) => {
      server.closeIdleConnections?.();
      server.close(error => error ? reject(error) : resolve());
    }),
  };
}

/**
 * 独立书柜页 + 主人接口的临时验证服务：同一回环端口提供静态页面和 API。
 * 默认页根是本插件自己的 public/。目前只由测试或手动预览调用，DSH 启动钩子还没接。
 */
export async function startBookcaseUi(bookcase, options = {}) {
  const { publicDir = DEFAULT_PUBLIC_DIR, ...rest } = options;
  return startOwnerApi(bookcase, { ...rest, publicDir });
}
