/**
 * `interjection` 配置段严格校验（fail-closed，2026-11-07）。
 *
 * 为什么单独成类：`configError.ts` 是「一文件一类」形态（`ConfigError`），再塞一个校验类会越红线；
 * 故与 `ssrfPolicyValidator` 同形：独立类 + 注册项接入。
 *
 * 返回值约定：返回**错误消息字符串**（合法则 `undefined`）而非抛 `ConfigError`——
 * 本模块因此无需 import `configError.ts` 的值，从根上避免 `configError ↔ 本模块` 的循环依赖。
 *
 * 插话词表不是安全放宽面（只影响话题分流的启发词表），故**不入** `workspaceTrust` 敏感键清单。
 */

import { ErrorMessage } from '../util/errorMessage.ts';
import type { FileConfig } from './configFile.ts';
import type { InterjectionConfig } from '../../contracts/ports/config/interjectionConfig.ts';
import { InterjectionLexicon } from '../core/steering/interjectionLexicon.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** `interjection` 段允许的 key 全集。 */
const INTERJECTION_KEYS: ReadonlySet<string> = new Set([
  'interruptMarkers',
  'relatedMarkers',
  'ackPattern',
  'stopTokens',
  'contextMessages',
  'contextChars',
  'overlapRatio',
]);

/** 词表类键（结构上必须是数组；逐条内容由运行时解析器校验）。 */
const INTERJECTION_LIST_KEYS = ['interruptMarkers', 'relatedMarkers', 'stopTokens'] as const;

/** interjection 配置段校验器（无状态，可并发复用）。 */
export class InterjectionConfigValidator {
  /**
   * 校验 `FileConfig.interjection`：结构 → 未知 key → 词表数组性 → 逐键内容（词表条目 /
   * 正则可编译 / 数值区间）。
   *
   * 内容校验**复用运行时同一个解析器**（`InterjectionLexicon.resolve`）：校验与装配的口径必须
   * 同源，否则会出现「配置层说合法、运行时却抛错（或反之）」的双口径。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时返回 undefined。
   */
  public validate(cfg: FileConfig): string | undefined {
    const raw = (cfg as Record<string, unknown>).interjection;
    if (raw === undefined) {
      return undefined;
    }
    if (!this.isPlainObject(raw)) {
      return KernelTexts.get('interjectionConfigValidator.validate.result.1');
    }
    for (const key of Object.keys(raw)) {
      if (!INTERJECTION_KEYS.has(key)) {
        return KernelTexts.get('interjectionConfigValidator.validate.result.2', { arg0: String(key), arg1: String([...INTERJECTION_KEYS].join(' / ')) });
      }
    }
    for (const key of INTERJECTION_LIST_KEYS) {
      const value = (raw as Record<string, unknown>)[key];
      if (value !== undefined && !Array.isArray(value)) {
        return KernelTexts.get('interjectionConfigValidator.validate.result.3', { arg0: String(key) });
      }
    }
    try {
      // 复用运行时解析器做逐键校验（未知键 / 非法条目 / 坏正则 / 越界一律抛错，不静默丢弃）。
      InterjectionLexicon.resolve(raw as InterjectionConfig);
      return undefined;
    } catch (error) {
      return ErrorMessage.of(error);
    }
  }

  /**
   * 是否普通对象（排除数组/null）——类型谓词，使调用点可直接按键取值。
   * @param value 待判值
   * @returns 是普通对象时为 true（并把类型收窄为 Record）
   */
  private isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}

/** 默认无状态实例（调用点以 `interjectionConfigValidator.validate` 零构造复用）。 */
export const interjectionConfigValidator = new InterjectionConfigValidator();
