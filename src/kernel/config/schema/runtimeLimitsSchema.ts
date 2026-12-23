
import type { LimitBound } from "../../../contracts/ports/config/runtimeLimits/limitBound.ts";
export type { LimitBound } from "../../../contracts/ports/config/runtimeLimits/limitBound.ts";
export type { LimitSection } from "../../../contracts/ports/config/runtimeLimits/limitSection.ts";

import type { LimitSection } from "../../../contracts/ports/config/runtimeLimits/limitSection.ts";

/** 结构定义：段 → 键 → 合法区间。 */
export const LIMIT_SCHEMA: Readonly<Record<LimitSection, Readonly<Record<string, LimitBound>>>> =
  Object.freeze({
    http: Object.freeze({
      headersTimeoutMs: { min: 1, max: 86_400_000 },
      requestTimeoutMs: { min: 1, max: 86_400_000 },
      maxConnections: { min: 1, max: 1_000_000 },
      maxBodyBytes: { min: 1_024, max: 1_073_741_824 },
      staticCacheMaxEntries: { min: 1, max: 100_000 },
      staticCacheMaxBytes: { min: 1_024, max: 1_073_741_824 },
    }),
    preview: Object.freeze({
      headersTimeoutMs: { min: 1, max: 86_400_000 },
      requestTimeoutMs: { min: 1, max: 86_400_000 },
      maxConnections: { min: 1, max: 100_000 },
    }),
    media: Object.freeze({
      processConcurrency: { min: 1, max: 64 },
    }),
    tools: Object.freeze({
      webFetchTimeoutMs: { min: 1, max: 300_000 },
      webFetchMaxBytes: { min: 1_024, max: 2_000_000 },
      shellConcurrency: { min: 1, max: 1_024 },
      shellQueuePerSession: { min: 1, max: 100_000 },
      shellQueueTotal: { min: 1, max: 1_000_000 },
    }),
    browser: Object.freeze({
      actionTimeoutMs: { min: 1, max: 600_000 },
      loadTimeoutMs: { min: 1, max: 600_000 },
      commandTimeoutMs: { min: 1, max: 600_000 },
      connectTimeoutMs: { min: 1, max: 600_000 },
      launchTimeoutMs: { min: 1, max: 600_000 },
      probeTimeoutMs: { min: 1, max: 600_000 },
      idleCloseMs: { min: 1_000, max: 86_400_000 },
    }),
    lsp: Object.freeze({
      requestTimeoutMs: { min: 1, max: 600_000 },
      diagnosticsTimeoutMs: { min: 1, max: 600_000 },
    }),
    maintenance: Object.freeze({
      // 配置段最低 1：把保留数调成 0 等于清空全部会话（env 旧语义不变，见数据文件 notes）。
      keepNewest: { min: 1, max: 1_000_000 },
      maxAgeDays: { min: 1, max: 36_500 },
      maxBytes: { min: 1_048_576, max: 1_099_511_627_776 },
      tmpOlderThanMs: { min: 60_000, max: 2_592_000_000 },
      intervalHours: { min: 1, max: 8_760 },
    }),
  });

/** 一段限制记录的允许 key 全集（数据文件里的字段）。 */
export const LIMIT_ENTRY_KEYS: ReadonlySet<string> = new Set(['value', 'env', 'notes']);

/** 段名全集（按稳定顺序，供报错文案与判据共用）。 */
export const LIMIT_SECTIONS: readonly LimitSection[] = [
  'http',
  'preview',
  'media',
  'tools',
  'browser',
  'lsp',
  'maintenance',
];

/** 环境变量名的合法形态（避免数据文件里写出 `undefined` 这类永远不会被读到的名字）。 */
export const LIMIT_ENV_NAME = /^[A-Z][A-Z0-9_]*$/;
