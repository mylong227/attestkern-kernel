import type { ResolvedRuntimeLimits } from '../../contracts/ports/config/runtimeLimits/resolvedRuntimeLimits.ts';
import type { RuntimeLimitsConfig } from '../../contracts/ports/config/runtimeLimits/runtimeLimitsConfig.ts';
import type { LimitBound } from '../../contracts/ports/config/runtimeLimits/limitBound.ts';
import type { LimitSection } from '../../contracts/ports/config/runtimeLimits/limitSection.ts';
import type { LimitEntry } from '../../contracts/ports/config/runtimeLimits/limitEntry.ts';
import type { z } from 'zod';
import {
  LEGACY_LIMIT_ENV, LIMIT_ENTRY_KEYS, LIMIT_ENV_NAME, LIMIT_SCHEMA, LIMIT_SECTIONS, RuntimeLimitsSlice,
} from '../config/schema/api/limits.ts';
import { log } from './logger.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import { builtinDefaults } from './builtinDefaults.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 运维限制的数据化实现（构造期读数据并校验；无状态之外只持不可变表）。 */
export class RuntimeLimits {
  public readonly slice: ReturnType<typeof RuntimeLimitsSlice.create>;
  private readonly entries: ReadonlyMap<string, LimitEntry>;
  private readonly baseline: ResolvedRuntimeLimits;

  public constructor(raw: unknown) {
    this.entries = RuntimeLimits.parseData(raw);
    this.slice = RuntimeLimitsSlice.create(this.entries);
    this.baseline = this.slice.parse({});
  }

  /** 优先级为显式配置、环境、实例数据默认值。未知键与非法显式值在入口拒绝。 */
  public resolve(
    config?: RuntimeLimitsConfig,
    env: Readonly<NodeJS.ProcessEnv> = adapterEnvironment.current(),
  ): ResolvedRuntimeLimits {
    return this.parse(this.inputs(config, env));
  }

  /** 独立 HTTP 服务仅消费 HTTP 限额，不因其它模块的环境值启动失败。 */
  public httpMaxConnections(
    config?: RuntimeLimitsConfig,
    env: Readonly<NodeJS.ProcessEnv> = adapterEnvironment.current(),
  ): number {
    return this.parse(this.inputs({ http: config?.http }, env, 'http')).http.maxConnections;
  }

  public defaults(): ResolvedRuntimeLimits {
    return this.baseline;
  }

  /** 配置文件仅校验，不把未配置的键提前填成默认值。 */
  public static validateConfig(raw: unknown): string | undefined {
    if (raw === undefined) return undefined;
    const result = runtimeLimits.slice.schema.safeParse(raw);
    return result.success ? undefined : RuntimeLimits.issue(result.error.issues[0]!);
  }

  private parse(input: RuntimeLimitsConfig): ResolvedRuntimeLimits {
    const result = this.slice.schema.safeParse(input);
    if (result.success) return result.data;
    throw new AttestError(ErrorCode.INVALID_ARGUMENT, RuntimeLimits.issue(result.error.issues[0]!));
  }

  public inputs(
    config: RuntimeLimitsConfig | undefined,
    env: Readonly<NodeJS.ProcessEnv>,
    only?: LimitSection,
  ): RuntimeLimitsConfig {
    if (config !== undefined && !RuntimeLimits.isRecord(config)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'limits 应为对象');
    }
    const input = { ...config };
    for (const section of LIMIT_SECTIONS) {
      if (only !== undefined && only !== section) continue;
      const supplied = config?.[section];
      if (supplied !== undefined && !RuntimeLimits.isRecord(supplied)) continue;
      const values = { ...supplied } as Record<string, number>;
      for (const [key, bounds] of Object.entries(LIMIT_SCHEMA[section])) {
        if (values[key] !== undefined) continue;
        const path = `${section}.${key}`;
        const entry = this.entries.get(path);
        if (!entry) throw new AttestError(ErrorCode.CONFIG_ERROR, `defaults/limits.json 缺少 ${path}`);
        const strict = entry.env;
        const name = strict ?? LEGACY_LIMIT_ENV[path];
        if (name === undefined) continue;
        const raw = env[name]?.trim();
        if (raw === undefined || raw === '') continue;
        const value = Number(raw);
        if (RuntimeLimitsSlice.validValue(value, bounds)) {
          values[key] = value;
        } else if (strict !== undefined) {
          throw new AttestError(ErrorCode.INVALID_ARGUMENT, RuntimeLimits.invalidNumber(`环境变量 ${name}`, value, bounds));
        } else {
          log.warn('limitEnv.invalid', { name, from: 'env', source: 'default' });
        }
      }
      input[section] = values;
    }
    return input;
  }

  private static issue(issue: z.core.$ZodIssue): string {
    const [section, key] = issue.path;
    if (issue.code === 'unrecognized_keys') {
      const name = issue.keys[0];
      return section === undefined
        ? `limits 含未知段 '${String(name)}'`
        : `limits.${String(section)} 含未知 key '${String(name)}'`;
    }
    if (section === undefined) return 'limits 应为对象';
    if (key === undefined) return `limits.${String(section)} 应为对象`;
    const path = `limits.${String(section)}.${String(key)}`;
    const bounds = LIMIT_SCHEMA[section as LimitSection][String(key)];
    if (bounds === undefined) return `${path} 不是已知限制项`;
    return issue.code === 'too_small' || issue.code === 'too_big'
      ? `${path} 应在 ${String(bounds.min)}～${String(bounds.max)} 之间`
      : `${path} 应为整数`;
  }

  private static invalidNumber(where: string, value: unknown, bounds: LimitBound): string {
    return Number.isInteger(value)
      ? `${where} 应在 ${String(bounds.min)}～${String(bounds.max)} 之间`
      : `${where} 应为整数`;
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
    const value = raw['value'];
    if (!RuntimeLimitsSlice.validValue(value, bounds)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, RuntimeLimits.invalidNumber(`${where}.value`, value, bounds));
    }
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
