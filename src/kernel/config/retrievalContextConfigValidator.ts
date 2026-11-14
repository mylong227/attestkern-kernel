/**
 * `retrievalContext` 配置段严格校验（M60，fail-closed）。
 *
 * 与 `calibratedAutonomyConfigValidator` 同形：独立类 + `configError` 注册项；返回**错误消息
 * 字符串**（合法则 undefined）而非抛 `ConfigError`，从根上避免循环依赖。
 * 校验与运行时解析**同源**（`resolve` 静态方法同处一类）：配置层说合法、运行时必须同样合法。
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FileConfig } from './configFile.ts';
import type { RetrievalContextConfig } from '../../contracts/ports/config/retrievalContextConfig.ts';
import type { RetrievalContextPolicy } from '../../contracts/ports/context/retrievalContextPort.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 段允许的 key 全集。 */
const KNOWN_SECTION_KEYS: ReadonlySet<string> = new Set(['mode', 'maxSnippets', 'maxTokens']);

/** mode 合法值（与契约字面量一一对应）。 */
const KNOWN_MODES: ReadonlySet<string> = new Set(['off', 'bm25']);

/** 出厂缺省（defaults/kernel/retrieval-context.json 的形状）。 */
interface FactoryDefaults {
  readonly mode: 'off' | 'bm25';
  readonly maxSnippets: number;
  readonly maxTokens: number;
}

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY = (() => {
  const file = fileURLToPath(new URL('../../../defaults/kernel/retrieval-context.json', import.meta.url));
  if (!existsSync(file)) {
    throw new Error(KernelTexts.get('retrievalContextConfigValidator.factory.error.1'));
  }
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<FactoryDefaults>;
  if (
    (raw.mode !== 'off' && raw.mode !== 'bm25') ||
    typeof raw.maxSnippets !== 'number' ||
    !Number.isInteger(raw.maxSnippets) ||
    raw.maxSnippets < 1 ||
    typeof raw.maxTokens !== 'number' ||
    !Number.isInteger(raw.maxTokens) ||
    raw.maxTokens < 1
  ) {
    throw new Error(KernelTexts.get('retrievalContextConfigValidator.factory.error.2'));
  }
  return raw as FactoryDefaults;
})();

/** 检索供给配置校验器（无状态，可并发复用）。 */
export class RetrievalContextConfigValidator {
  private constructor() {}

  /**
   * 校验 `FileConfig.retrievalContext`：结构 → 未知 key → mode 枚举 → 上界区间（正整数）。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 undefined。
   */
  public static validate(cfg: FileConfig): string | undefined {
    const raw = (cfg as Record<string, unknown>).retrievalContext;
    if (raw === undefined) return undefined;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return KernelTexts.get('retrievalContextConfigValidator.validate.result.1');
    }
    const section = raw as Record<string, unknown>;
    for (const key of Object.keys(section)) {
      if (!KNOWN_SECTION_KEYS.has(key)) {
        return KernelTexts.get('retrievalContextConfigValidator.validate.result.2', {
          arg0: key,
          arg1: [...KNOWN_SECTION_KEYS].join(' / '),
        });
      }
    }
    if (
      section['mode'] !== undefined &&
      (typeof section['mode'] !== 'string' || !KNOWN_MODES.has(section['mode']))
    ) {
      return KernelTexts.get('retrievalContextConfigValidator.validate.result.3');
    }
    for (const key of ['maxSnippets', 'maxTokens'] as const) {
      const value = section[key];
      if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 1)) {
        return KernelTexts.get('retrievalContextConfigValidator.validate.result.4', { arg0: key });
      }
    }
    return undefined;
  }

  /**
   * 解析段为运行时形状（与 validate 同源；用户键逐键覆盖出厂缺省）。
   * mode 做**白名单复核**（review-r5 P2-10）：直构 `Agent` 绕过文件层校验时，非法值
   * fail-closed 回落出厂缺省（off），绝不把未知枚举当 bm25 放行。
   * @param config 用户段（可 undefined = 全默认 + off）。
   * @returns 组装直用的解析结论。
   */
  public static resolve(config?: RetrievalContextConfig): RetrievalContextPolicy {
    const mode = config?.mode === 'bm25' || config?.mode === 'off' ? config.mode : FACTORY.mode;
    return {
      mode,
      maxSnippets: config?.maxSnippets ?? FACTORY.maxSnippets,
      maxTokens: config?.maxTokens ?? FACTORY.maxTokens,
    };
  }
}
