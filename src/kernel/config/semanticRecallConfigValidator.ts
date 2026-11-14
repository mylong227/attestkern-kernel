/**
 * `semanticRecall` 配置段严格校验（M61，fail-closed）。
 *
 * 与 `retrievalContextConfigValidator` 同形：独立类 + `configError` 注册项；返回**错误消息
 * 字符串**（合法则 undefined）。`requested` 是「是否应构造嵌入适配器」的**单一真源**——
 * 配置层（`ConfigFactory.buildEmbeddingPort`）与诊断层（`KernelSentinel` / `capabilities`）
 * 共用同一判定，杜绝「装配开、诊断报 off」的双口径。
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FileConfig } from './configFile.ts';
import type { SemanticRecallConfig } from '../../contracts/ports/config/semanticRecallConfig.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 段允许的 key 全集。 */
const KNOWN_SECTION_KEYS: ReadonlySet<string> = new Set(['mode']);

/** 出厂缺省（defaults/kernel/semantic-recall.json 的形状）。 */
interface FactoryDefaults {
  readonly mode: 'off' | 'on';
}

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY = (() => {
  const file = fileURLToPath(new URL('../../../defaults/kernel/semantic-recall.json', import.meta.url));
  if (!existsSync(file)) {
    throw new Error(KernelTexts.get('semanticRecallConfigValidator.factory.error.1'));
  }
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<FactoryDefaults>;
  if (raw.mode !== 'off' && raw.mode !== 'on') {
    throw new Error(KernelTexts.get('semanticRecallConfigValidator.factory.error.2'));
  }
  return raw as FactoryDefaults;
})();

/** 语义召回配置校验器（无状态，可并发复用）。 */
export class SemanticRecallConfigValidator {
  private constructor() {}

  /**
   * 校验 `FileConfig.semanticRecall`：结构 → 未知 key → mode 枚举。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 undefined。
   */
  public static validate(cfg: FileConfig): string | undefined {
    const raw = (cfg as Record<string, unknown>).semanticRecall;
    if (raw === undefined) return undefined;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return KernelTexts.get('semanticRecallConfigValidator.validate.result.1');
    }
    const section = raw as Record<string, unknown>;
    for (const key of Object.keys(section)) {
      if (!KNOWN_SECTION_KEYS.has(key)) {
        return KernelTexts.get('semanticRecallConfigValidator.validate.result.2', {
          arg0: key,
          arg1: [...KNOWN_SECTION_KEYS].join(' / '),
        });
      }
    }
    if (
      section['mode'] !== undefined &&
      (typeof section['mode'] !== 'string' || (section['mode'] !== 'off' && section['mode'] !== 'on'))
    ) {
      return KernelTexts.get('semanticRecallConfigValidator.validate.result.3');
    }
    return undefined;
  }

  /**
   * 「是否应构造嵌入适配器」的单一真源：显式 `mode` 恒优先；段缺省时 env
   * `OMNI_SEMANTIC_RECALL=1` 作为兼容别名；都未给时回落出厂缺省（off）。
   * @param config 用户段（可 undefined）。
   * @returns 需要构造嵌入适配器为 true。
   */
  public static requested(config?: SemanticRecallConfig): boolean {
    if (config?.mode !== undefined) {
      return config.mode === 'on';
    }
    if (process.env.OMNI_SEMANTIC_RECALL === '1') {
      return true;
    }
    return FACTORY.mode === 'on';
  }
}
