/**
 * dsh-bookcase 的正式接线入口。
 * 只有 DSH 真正加载并调用 apply(ctx) 才注册工具、打开书柜或监听端口。
 * 工具规格在 runtime 内转成注册表接收的 JSON Schema；不依赖其他插件里的模块。
 */
import { createBookcaseRuntime } from './runtime.js';

export { name, inject, DEFAULT_PORT } from './runtime.js';

const defaultRuntime = createBookcaseRuntime();
export function apply(ctx) { return defaultRuntime.apply(ctx); }
