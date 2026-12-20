/**
 * 可独立测试的书柜运行时。把作者侧规格转换成注册表需要的 JSON Schema 工具后，
 * 才调用 ctx.tools.register；不动态寻找或依赖其他插件的模块。
 */
import os from 'node:os';
import path from 'node:path';
import { openBookcase } from './bookcase.js';
import { startBookcaseUi } from './owner-api.js';
import { createReaderToolSpec } from './reader-tool.js';
import { toRegistryTool } from './registry-tool.js';
import { createCloudAnalyst, DEFAULT_ANALYST_PROVIDER, DEFAULT_ANALYST_MODEL } from './cloud-analyst.js';

export const name = 'dsh-bookcase';
export const inject = ['tools', 'llm'];
export const DEFAULT_PORT = 16303;

const READER_METHODS = ['listBooks', 'shelf', 'readNext', 'rereadLast', 'resumeReading', 'recommendations', 'recordRecommendation', 'respondRecommendation', 'wishes', 'writeWish', 'editWish', 'withdrawWish', 'notes', 'reflect', 'annotate', 'editNote', 'deleteNote'];

function warn(logger, ...args) {
  if (typeof logger?.warn === 'function') logger.warn(...args);
  else if (typeof logger === 'function') logger(...args);
}

export function createBookcaseRuntime(options = {}) {
  const libraryDir = options.libraryDir ?? process.env.DSH_BOOKCASE_LIBRARY_DIR ?? path.join(os.homedir(), '.dsh', 'bookcase-books');
  const dataDir = options.dataDir ?? process.env.DSH_BOOKCASE_HOME ?? path.join(os.homedir(), '.dsh', 'bookcase');
  const port = options.port ?? DEFAULT_PORT;
  const logger = options.logger ?? console;
  let currentServer = null;
  let currentApp = null;
  let startPromise = null;

  function apply(ctx) {
    ctx.effect(() => {
      let stopped = false;
      let resolveStarted;
      let rejectStarted;
      let appPromise = null;
      const getReady = () => {
        if (appPromise) return appPromise;
        appPromise = (async () => {
          const llm = options.llm ?? ctx.llm;
          let analyst = null;
          let continuityUnavailable = null;
          if (typeof llm?.stream === 'function') {
            try {
              analyst = createCloudAnalyst({
                llm,
                provider: options.provider ?? process.env.DSH_BOOKCASE_PROVIDER ?? DEFAULT_ANALYST_PROVIDER,
                model: options.model ?? process.env.DSH_BOOKCASE_MODEL ?? DEFAULT_ANALYST_MODEL,
                maxTokens: options.analysisMaxTokens,
                reasoningEffort: options.analysisReasoningEffort,
                timeoutMs: options.analysisTimeoutMs,
              });
            } catch (error) { continuityUnavailable = `云端阅读账没有配置好：${error?.message || error}`; }
          } else {
            continuityUnavailable = '宿主的云端模型服务不可用，辅助阅读账暂时没开；原文仍可读。';
          }
          return openBookcase({
            libraryDir, dataDir, analyst, continuityUnavailable, logger, reentryGapMs: options.reentryGapMs,
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            ...(options.downloadTimeoutMs !== undefined ? { downloadTimeoutMs: options.downloadTimeoutMs } : {}),
          });
        })().catch(error => {
          warn(logger, `[dsh-bookcase] 书柜没能打开：${error?.message || error}`);
          throw error;
        });
        return appPromise;
      };

      const readerFacade = Object.freeze(Object.fromEntries(READER_METHODS.map(method => [method, async (...args) => {
        const app = await getReady();
        return app.reader[method](...args);
      }])));

      let unregister;
      try {
        const registeredTool = toRegistryTool(createReaderToolSpec({ reader: readerFacade }));
        unregister = ctx.tools.register(registeredTool);
      } catch (error) {
        warn(logger, `[dsh-bookcase] 工具没能注册：${error?.message || error}`);
        throw error;
      }

      startPromise = new Promise((resolve, reject) => { resolveStarted = resolve; rejectStarted = reject; });
      const ready = getReady();
      void ready.then(async app => {
        if (stopped) return null;
        const handle = await startBookcaseUi(app, { port, host: '127.0.0.1' });
        if (stopped) { await handle.close(); return null; }
        currentApp = app;
        currentServer = handle;
        resolveStarted(handle);
        return handle;
      }).catch(error => {
        if (!stopped) {
          warn(logger, `[dsh-bookcase] 书柜页没有起来：${error?.message || error}`);
          rejectStarted(error);
        }
      });

      return () => {
        stopped = true;
        const handle = currentServer;
        currentServer = null;
        currentApp = null;
        if (typeof unregister === 'function') {
          try { unregister(); } catch (error) { warn(logger, `[dsh-bookcase] 工具注销时出错：${error?.message || error}`); }
        } else if (typeof unregister?.dispose === 'function') {
          try { unregister.dispose(); } catch (error) { warn(logger, `[dsh-bookcase] 工具注销时出错：${error?.message || error}`); }
        }
        if (handle) {
          void handle.close().catch(error => warn(logger, `[dsh-bookcase] 书柜页关闭时出错：${error?.message || error}`));
        }
        if (appPromise) {
          void appPromise.then(app => app.close?.()).catch(() => {});
        }
      };
    }, 'dsh-bookcase: reader tool and independent page');
  }

  return {
    apply,
    async waitForServer() {
      if (!startPromise) throw new Error('工具没有完成注册，书柜没有启动');
      return startPromise;
    },
    get server() { return currentServer; },
    get app() { return currentApp; },
    get libraryDir() { return libraryDir; },
    get dataDir() { return dataDir; },
    get port() { return port; },
  };
}
