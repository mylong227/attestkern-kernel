import type { BrowserLimits } from '../../contracts/ports/config/runtimeLimits/browserLimits.ts';
import type { HttpLimits } from '../../contracts/ports/config/runtimeLimits/httpLimits.ts';
import type { LspLimits } from '../../contracts/ports/config/runtimeLimits/lspLimits.ts';
import type { MaintenanceLimits } from '../../contracts/ports/config/runtimeLimits/maintenanceLimits.ts';
import type { MediaLimits } from '../../contracts/ports/config/runtimeLimits/mediaLimits.ts';
import type { PreviewLimits } from '../../contracts/ports/config/runtimeLimits/previewLimits.ts';
import type { ResolvedRuntimeLimits } from '../../contracts/ports/config/runtimeLimits/resolvedRuntimeLimits.ts';
import type { RuntimeLimitsConfig } from '../../contracts/ports/config/runtimeLimits/runtimeLimitsConfig.ts';
import type { ToolsLimits } from '../../contracts/ports/config/runtimeLimits/toolsLimits.ts';
import { KernelEnv } from '../config/kernelEnv.ts';
import { builtinDefaults } from './builtinDefaults.ts';
import type { LimitEntry } from "./runtimeLimits/limitEntry.ts";
import {
LIMIT_ENTRY_KEYS,
LIMIT_ENV_NAME,
LIMIT_SCHEMA,
LIMIT_SECTIONS,
type LimitBound,
type LimitSection,
} from './runtimeLimitsSchema.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 运维限制的数据化实现（构造期读数据并校验；无状态之外只持不可变表）。 */
export class RuntimeLimits {
  /** `段.键` → 记录（构造期已逐条校验）。 */
  private readonly entries: ReadonlyMap<string, LimitEntry>;

  /**
   * @param raw `defaults/limits.json` 的原始内容（构造期逐条校验，非法即抛错）。
   * @throws Error 结构非法 / 缺键 / 未知键 / 越界 / env 名非法或重复时抛出
   */
  public constructor(raw: unknown) {
    this.entries = RuntimeLimits.parseData(raw);
  }

  /**
   * 解析**生效**限制表：配置 > 环境变量 > 数据默认值。
   * @param config `attestkern.json` 的 `limits` 段（缺省表示未配置）。
   * @param env 环境变量表（缺省 `process.env`；判据可注入）。
   * @returns 每段每项都有值的完整限制表。
   * @throws Error 配置项或环境变量的值不是合法整数 / 越界时抛出（绝不静默回落）
   */
  public resolve(
    config?: RuntimeLimitsConfig,
    env: Readonly<Record<string, string | undefined>> = KernelEnv.current(),
  ): ResolvedRuntimeLimits {
    return {
      http: this.resolveHttp(config?.http, env),
      preview: this.resolvePreview(config?.preview, env),
      tools: this.resolveTools(config?.tools, env),
      browser: this.resolveBrowser(config?.browser, env),
      lsp: this.resolveLsp(config?.lsp, env),
      media: this.resolveMedia(config?.media, env),
      maintenance: this.resolveMaintenance(config?.maintenance, env),
    };
  }

  /**
   * 内核自带 HTTP 端点（AG-UI / MCP / Workbench）的**生效**连接上限。
   *
   * 2026-12-12 CR4（R4/p17-4）：这些端点此前各读 `defaults()`——配置与环境变量对它们完全
   * 无效（同一份 limits 在 app 侧走 `resolve`、在内核端点走「出厂值」），运维「降连接数防
   * fd 耗尽」时表现为部分生效。现在统一走本入口（配置 > 环境变量 > 数据默认值），
   * 让端点之间只剩**一个**口径，而不是每个端点各自写一遍 `resolve(...).http.maxConnections`。
   *
   * @param config `attestkern.json` 的 `limits` 段（缺省表示未配置）。
   * @param env 环境变量表（缺省 `process.env`；判据可注入）。
   * @returns 生效连接上限。
   * @throws Error 配置项或环境变量不是合法整数 / 越界时抛出（绝不静默回落）
   */
  public httpMaxConnections(
    config?: RuntimeLimitsConfig,
    env: Readonly<Record<string, string | undefined>> = KernelEnv.current(),
  ): number {
    return this.resolveHttp(config?.http, env).maxConnections;
  }

  /**
   * 出厂默认值（不读环境变量、不读配置）。
   * @returns 数据文件里的完整限制表。
   */
  public defaults(): ResolvedRuntimeLimits {
    return {
      http: this.resolveHttp(undefined, {}),
      preview: this.resolvePreview(undefined, {}),
      tools: this.resolveTools(undefined, {}),
      browser: this.resolveBrowser(undefined, {}),
      lsp: this.resolveLsp(undefined, {}),
      media: this.resolveMedia(undefined, {}),
      maintenance: this.resolveMaintenance(undefined, {}),
    };
  }

  /**
   * 校验 `attestkern.json` 的 `limits` 段（供配置加载期 fail-closed 使用）。
   *
   * 只报**写错了**（结构 / 未知段 / 未知键 / 非整数 / 越界）；不在这里读环境变量——
   * env 的合法性由 {@link resolve} 在读取时点名报错。
   * @param raw 配置里的原始值（可能是 undefined）。
   * @returns 首个错误消息；合法时 `undefined`。
   */
  public static validateConfig(raw: unknown): string | undefined {
    if (raw === undefined) {
      return undefined;
    }
    if (!RuntimeLimits.isRecord(raw)) {
      return `limits 应为对象（形如 {"http":{"headersTimeoutMs":45000}}）`;
    }
    for (const section of Object.keys(raw)) {
      if (!(LIMIT_SECTIONS as readonly string[]).includes(section)) {
        return `limits 含未知段 '${String(section)}'（允许：${String(LIMIT_SECTIONS.join(' / '))}）`;
      }
      const body = raw[section];
      if (!RuntimeLimits.isRecord(body)) {
        return `limits.${String(section)} 应为对象`;
      }
      const bounds = LIMIT_SCHEMA[section as LimitSection];
      for (const [key, value] of Object.entries(body)) {
        if (!Object.prototype.hasOwnProperty.call(bounds, key)) {
          return `limits.${String(section)} 含未知 key '${String(key)}'（允许：${String(Object.keys(bounds).join(' / '))}）`;
        }
        const message = RuntimeLimits.rangeMessage(`limits.${section}.${key}`, value, bounds[key]);
        if (message !== undefined) {
          return message;
        }
      }
    }
    return undefined;
  }

  /**
   * 解析 http 段（逐键走 `value` 的优先级链）。
   * @param overrides 配置文件覆盖值。
   * @param env 环境变量表。
   * @returns 完整 http 限制。
   */
  private resolveHttp(
    overrides: Partial<HttpLimits> | undefined,
    env: Readonly<Record<string, string | undefined>>,
  ): HttpLimits {
    return {
      headersTimeoutMs: this.value('http', 'headersTimeoutMs', overrides?.headersTimeoutMs, env),
      requestTimeoutMs: this.value('http', 'requestTimeoutMs', overrides?.requestTimeoutMs, env),
      maxConnections: this.value('http', 'maxConnections', overrides?.maxConnections, env),
      maxBodyBytes: this.value('http', 'maxBodyBytes', overrides?.maxBodyBytes, env),
      staticCacheMaxEntries: this.value(
        'http',
        'staticCacheMaxEntries',
        overrides?.staticCacheMaxEntries,
        env,
      ),
      staticCacheMaxBytes: this.value(
        'http',
        'staticCacheMaxBytes',
        overrides?.staticCacheMaxBytes,
        env,
      ),
    };
  }

  /**
   * 解析 preview 段。
   * @param overrides 配置文件覆盖值。
   * @param env 环境变量表。
   * @returns 完整 preview 限制。
   */
  private resolvePreview(
    overrides: Partial<PreviewLimits> | undefined,
    env: Readonly<Record<string, string | undefined>>,
  ): PreviewLimits {
    return {
      headersTimeoutMs: this.value('preview', 'headersTimeoutMs', overrides?.headersTimeoutMs, env),
      requestTimeoutMs: this.value('preview', 'requestTimeoutMs', overrides?.requestTimeoutMs, env),
      maxConnections: this.value('preview', 'maxConnections', overrides?.maxConnections, env),
    };
  }

  /**
   * 解析 tools 段。
   * @param overrides 配置文件覆盖值。
   * @param env 环境变量表。
   * @returns 完整 tools 限额。
   */
  private resolveTools(
    overrides: Partial<ToolsLimits> | undefined,
    env: Readonly<Record<string, string | undefined>>,
  ): ToolsLimits {
    return {
      webFetchTimeoutMs: this.value(
        'tools',
        'webFetchTimeoutMs',
        overrides?.webFetchTimeoutMs,
        env,
      ),
      webFetchMaxBytes: this.value('tools', 'webFetchMaxBytes', overrides?.webFetchMaxBytes, env),
      shellConcurrency: this.value('tools', 'shellConcurrency', overrides?.shellConcurrency, env),
      shellQueuePerSession: this.value(
        'tools',
        'shellQueuePerSession',
        overrides?.shellQueuePerSession,
        env,
      ),
      shellQueueTotal: this.value('tools', 'shellQueueTotal', overrides?.shellQueueTotal, env),
    };
  }

  /**
   * 解析 browser 段。
   * @param overrides 配置文件覆盖值。
   * @param env 环境变量表。
   * @returns 完整 browser 限额。
   */
  private resolveBrowser(
    overrides: Partial<BrowserLimits> | undefined,
    env: Readonly<Record<string, string | undefined>>,
  ): BrowserLimits {
    return {
      actionTimeoutMs: this.value('browser', 'actionTimeoutMs', overrides?.actionTimeoutMs, env),
      loadTimeoutMs: this.value('browser', 'loadTimeoutMs', overrides?.loadTimeoutMs, env),
      commandTimeoutMs: this.value('browser', 'commandTimeoutMs', overrides?.commandTimeoutMs, env),
      connectTimeoutMs: this.value('browser', 'connectTimeoutMs', overrides?.connectTimeoutMs, env),
      launchTimeoutMs: this.value('browser', 'launchTimeoutMs', overrides?.launchTimeoutMs, env),
      probeTimeoutMs: this.value('browser', 'probeTimeoutMs', overrides?.probeTimeoutMs, env),
      idleCloseMs: this.value('browser', 'idleCloseMs', overrides?.idleCloseMs, env),
    };
  }

  /**
   * 解析 lsp 段。
   * @param overrides 配置文件覆盖值。
   * @param env 环境变量表。
   * @returns 完整 lsp 限额。
   */
  /**
   * 解析 media 段（ffmpeg/ffprobe 并发上限）。
   *
   * **env 语义**：`ATTESTKERN_MEDIA_PROCESS_CONCURRENCY` 由调用点的 `RuntimeFlags.intEnv` 宽松解释
   * （写错回落默认），数据里的 env 字段只作文档声明；配置段是严格层。
   */
  private resolveMedia(
    overrides: Partial<MediaLimits> | undefined,
    env: Readonly<Record<string, string | undefined>>,
  ): MediaLimits {
    return {
      processConcurrency: this.value('media', 'processConcurrency', overrides?.processConcurrency, env),
    };
  }
  private resolveLsp(
    overrides: Partial<LspLimits> | undefined,
    env: Readonly<Record<string, string | undefined>>,
  ): LspLimits {
    return {
      requestTimeoutMs: this.value('lsp', 'requestTimeoutMs', overrides?.requestTimeoutMs, env),
      diagnosticsTimeoutMs: this.value(
        'lsp',
        'diagnosticsTimeoutMs',
        overrides?.diagnosticsTimeoutMs,
        env,
      ),
    };
  }

  /**
   * 解析 maintenance 段。
   *
   * **注意**：维护旋钮的 env（`ATTESTKERN_GC_KEEP` / `ATTESTKERN_GC_MAX_AGE_DAYS` / `ATTESTKERN_GC_MAX_BYTES` /
   * `ATTESTKERN_MAINTENANCE_INTERVAL_HOURS`）**刻意不登记在本段**——它们由 `MaintenanceRunner` 按旧语义
   * 解释（写错忽略并回落默认，维护不许因一个坏环境变量停摆）。本方法只解析「数据默认值 + 配置覆盖」，
   * 环境变量由调用方在其上叠加（见 `maintenanceRunner.ts` 的层级注释）。
   * @param overrides 配置文件覆盖值。
   * @param env 环境变量表（本段数据未声明 env，故实际不参与解析）。
   * @returns 完整 maintenance 限制。
   */
  private resolveMaintenance(
    overrides: Partial<MaintenanceLimits> | undefined,
    env: Readonly<Record<string, string | undefined>>,
  ): MaintenanceLimits {
    return {
      keepNewest: this.value('maintenance', 'keepNewest', overrides?.keepNewest, env),
      maxAgeDays: this.value('maintenance', 'maxAgeDays', overrides?.maxAgeDays, env),
      maxBytes: this.value('maintenance', 'maxBytes', overrides?.maxBytes, env),
      tmpOlderThanMs: this.value('maintenance', 'tmpOlderThanMs', overrides?.tmpOlderThanMs, env),
      intervalHours: this.value('maintenance', 'intervalHours', overrides?.intervalHours, env),
    };
  }

  /**
   * 取一项的生效值：配置 > 环境变量 > 数据默认值。
   * @param section 段名。
   * @param key 键名。
   * @param override 配置覆盖值（undefined = 未配）。
   * @param env 环境变量表。
   * @returns 生效整数。
   * @throws Error 配置值或环境变量非法时抛出（消息点名来源）
   */
  private value(
    section: LimitSection,
    key: string,
    override: number | undefined,
    env: Readonly<Record<string, string | undefined>>,
  ): number {
    if (override !== undefined) {
      return RuntimeLimits.assertValue(section, key, override, `limits.${section}.${key}`);
    }
    const entry = this.entries.get(`${section}.${key}`);
    if (entry === undefined) {
      // 构造期已保证完备；这里只防「表被外部改坏」的防御性分支。
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, `defaults/limits.json 缺少 ${String(section)}.${String(key)}`);
    }
    if (entry.env === undefined) {
      return entry.value;
    }
    const raw = (env[entry.env] ?? '').trim();
    if (raw === '') {
      return entry.value;
    }
    return RuntimeLimits.assertValue(
      section,
      key,
      RuntimeLimits.envInteger(entry.env, raw),
      entry.env,
    );
  }

  /**
   * 环境变量值 → 整数（非整数直接点名报错，不静默回落）。
   * @param name 变量名。
   * @param raw 原始文本（已去空白、非空）。
   * @returns 解析出的整数（范围由 `assertValue` 再校验）。
   * @throws Error 不是整数时抛出
   */
  private static envInteger(name: string, raw: string): number {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `环境变量 ${String(name)} 应为整数（收到 "${String(raw)}"）`);
    }
    return parsed;
  }

  /**
   * 断言取值落在该键的合法区间内。
   * @param section 段名。
   * @param key 键名。
   * @param value 待校验值。
   * @param origin 报错来源（配置路径或环境变量名）。
   * @returns 原值。
   * @throws Error 非整数 / 越界时抛出
   */
  private static assertValue(
    section: LimitSection,
    key: string,
    value: number,
    origin: string,
  ): number {
    const bounds = LIMIT_SCHEMA[section][key];
    const message = RuntimeLimits.rangeMessage(origin, value, bounds);
    if (message !== undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, message);
    }
    return value;
  }

  /**
   * 生成区间校验消息（合法返回 undefined）。
   * @param where 报错定位。
   * @param value 待校验值。
   * @param bounds 合法区间（undefined = 该键不存在）。
   * @returns 错误消息或 undefined。
   */
  private static rangeMessage(
    where: string,
    value: unknown,
    bounds: LimitBound | undefined,
  ): string | undefined {
    if (bounds === undefined) {
      return `${String(where)} 不是已知限制项`;
    }
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      return `${String(where)} 应为整数（收到 ${String(JSON.stringify(value))}）`;
    }
    if (value < bounds.min || value > bounds.max) {
      return `${String(where)} 应在 ${String(bounds.min)}～${String(bounds.max)} 之间（收到 ${String(value)}）`;
    }
    return undefined;
  }

  /**
   * 解析并校验数据文件。
   * @param raw 数据文件原始内容。
   * @returns `段.键` → 记录。
   * @throws Error 结构非法 / 缺键 / 未知段或键 / 越界 / env 名非法或重复时抛出
   */
  private static parseData(raw: unknown): ReadonlyMap<string, LimitEntry> {
    if (!RuntimeLimits.isRecord(raw)) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, `defaults/limits.json 应为对象（段名 → 键 → 记录）`);
    }
    const out = new Map<string, LimitEntry>();
    const envNames = new Set<string>();
    for (const name of Object.keys(raw)) {
      if (!(LIMIT_SECTIONS as readonly string[]).includes(name)) {
        throw new AttestError(ErrorCode.LIMIT_EXCEEDED, 
          `defaults/limits.json 含未知段 '${String(name)}'（允许：${String(LIMIT_SECTIONS.join(' / '))}）`,
        );
      }
      const section = name as LimitSection;
      const body = raw[section];
      if (!RuntimeLimits.isRecord(body)) {
        throw new AttestError(ErrorCode.LIMIT_EXCEEDED, `defaults/limits.json 的 ${String(section)} 段应为对象`);
      }
      const bounds = LIMIT_SCHEMA[section];
      for (const [key, bound] of Object.entries(bounds)) {
        const where = `defaults/limits.json ${section}.${key}`;
        const record = body[key];
        if (record === undefined) {
          throw new AttestError(ErrorCode.INVALID_ARGUMENT, `${String(where)} 缺失（数据文件必须给全每段的每个键）`);
        }
        out.set(`${section}.${key}`, RuntimeLimits.parseEntry(record, where, bound, envNames));
      }
      for (const key of Object.keys(body)) {
        if (!Object.prototype.hasOwnProperty.call(bounds, key)) {
          throw new AttestError(ErrorCode.LIMIT_EXCEEDED, 
            `defaults/limits.json 的 ${String(section)} 含未知键 '${String(key)}'（允许：${String(Object.keys(bounds).join(' / '))}）`,
          );
        }
      }
    }
    for (const section of LIMIT_SECTIONS) {
      if (!Object.prototype.hasOwnProperty.call(raw, section)) {
        throw new AttestError(ErrorCode.LIMIT_EXCEEDED, `defaults/limits.json 缺少 ${String(section)} 段`);
      }
    }
    return out;
  }

  /**
   * 解析单条记录。
   * @param raw 原始记录。
   * @param where 报错定位。
   * @param bounds 合法区间。
   * @param envNames 已见过的环境变量名（查重）。
   * @returns 记录。
   * @throws Error 字段非法时抛出
   */
  private static parseEntry(
    raw: unknown,
    where: string,
    bounds: LimitBound,
    envNames: Set<string>,
  ): LimitEntry {
    if (!RuntimeLimits.isRecord(raw)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `${String(where)} 应为对象（{ value, env?, notes? }）`);
    }
    for (const key of Object.keys(raw)) {
      if (!LIMIT_ENTRY_KEYS.has(key)) {
        throw new AttestError(ErrorCode.LIMIT_EXCEEDED, 
          `${String(where)} 含未知字段 '${String(key)}'（允许：${String([...LIMIT_ENTRY_KEYS].join(' / '))}）`,
        );
      }
    }
    const message = RuntimeLimits.rangeMessage(`${where}.value`, raw['value'], bounds);
    if (message !== undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, message);
    }
    const value = raw['value'] as number;
    const env = raw['env'];
    if (env !== undefined) {
      if (typeof env !== 'string' || !LIMIT_ENV_NAME.test(env)) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, 
          `${String(where)}.env 应为形如 ATTESTKERN_XXX 的环境变量名（收到 ${String(JSON.stringify(env))}）`,
        );
      }
      if (envNames.has(env)) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, `${String(where)}.env 与其他限制项重复使用环境变量 ${String(env)}`);
      }
      envNames.add(env);
    }
    const notes = raw['notes'];
    if (notes !== undefined && (typeof notes !== 'string' || notes.trim() === '')) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `${String(where)}.notes 应为非空字符串`);
    }
    return {
      value,
      ...(env !== undefined ? { env } : {}),
      ...(notes !== undefined ? { notes } : {}),
    };
  }

  /**
   * 是否普通对象（排除数组 / null）。
   * @param value 待判值。
   * @returns 是普通对象时 true。
   */
  private static isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}

/**
 * 默认实例（组合根单例）：数据在构造期读出并校验，缺文件 / 结构非法即当场抛错。
 */
export const runtimeLimits = new RuntimeLimits(builtinDefaults.json('limits'));
