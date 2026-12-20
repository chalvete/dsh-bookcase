/**
 * 外部书源契约（预留，不是联网实现）。
 *
 * 一个书源适配器只负责把自己的内容整理成不可变、规范的纯文本快照：
 *   list(context) -> Promise<BookDescriptor[]>
 *   load(book, context) -> Promise<{ text: string, version: string }>
 *
 * BookDescriptor: { id, title, source: { kind, locator }, format }
 * - id 必须跨调用稳定，且不同来源之间不重复。
 * - locator 由适配器解释：本地 TXT 是相对文件名；未来的 Git 书源可以是
 *   仓库 + 提交版本 + 路径；网页书源也可以是适配器自己保存的快照引用。
 * - load 返回的 text 必须已经转成可读的 Unicode 纯文本；version 必须在这份
 *   文本改变时改变。书签锚点和整书 version 都属于书库核心，不交给各适配器。
 * - 网络、令牌、限流、重试、缓存、许可与来源站点规则由各适配器自己负责。
 *   书库核心不 import 任何网络客户端；本次也没有实现任何远程适配器。
 */
export class BookSourceAdapter {
  get kind() { throw new Error('书源适配器必须提供 kind'); }

  async list(_context) {
    throw new Error('这个书源还没有实现 list');
  }

  async load(_book, _context) {
    throw new Error('这个书源还没有实现 load');
  }
}

export function assertBookSourceAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') throw new TypeError('书源适配器必须是对象');
  if (typeof adapter.kind !== 'string' || !/^[a-z][a-z0-9-]*$/.test(adapter.kind)) {
    throw new TypeError('书源适配器的 kind 只能是小写字母、数字和连字符');
  }
  if (typeof adapter.list !== 'function' || typeof adapter.load !== 'function') {
    throw new TypeError(`书源适配器 ${adapter.kind} 缺少 list 或 load`);
  }
  return adapter;
}
