/**
 * `contextPolicy` 配置段严格校验（M63，fail-closed）。
 *
 * 与 `semanticRecallConfigValidator` 同形：独立类 + `configError` 注册项；返回**错误消息
 * 字符串**（合法则 undefined）。`resolve` 与 validate 同源：解析结论（`ResolvedContextPolicy`）
 * 是 `StepContextBuilder` 消费的运行时形状——缺省两级全 false（当前行为显式快照）。
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FileConfig } from './configFile.ts';
import type { ContextPolicyConfig } from '../../contracts/ports/config/contextPolicyConfig.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 段允许的 key 全集。 */
const KNOWN_SECTION_KEYS: ReadonlySet<string> = new Set(['degradeLadder']);

/** 阶梯子键全集。 */
const KNOWN_LADDER_KEYS: ReadonlySet<string> = new Set(['shapersAggressive', 'compactionForce']);

/** 出厂缺省（defaults/kernel/context-policy.json 的形状）。 */
interface FactoryDefaults {
  readonly degradeLadder: { readonly shapersAggressive: boolean; readonly compactionForce: boolean };
}

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY = (() => {
  const file = fileURLToPath(new URL('../../../defaults/kernel/context-policy.json', import.meta.url));
  if (!existsSync(file)) {
    throw new Error(KernelTexts.get('contextPolicyConfigValidator.factory.error.1'));
  }
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<FactoryDefaults>;
  const ladder = raw.degradeLadder;
  if (
    ladder === undefined ||
    typeof ladder.shapersAggressive !== 'boolean' ||
    typeof ladder.compactionForce !== 'boolean'
  ) {
    throw new Error(KernelTexts.get('contextPolicyConfigValidator.factory.error.2'));
  }
  return raw as FactoryDefaults;
})();

/** 解析结论（StepContextBuilder 消费的运行时形状；两级全 false = 当前行为快照）。 */
export interface ResolvedContextPolicy {
  readonly degradeLadder: { readonly shapersAggressive: boolean; readonly compactionForce: boolean };
}

/** 上下文工程策略校验器（无状态，可并发复用）。 */
export class ContextPolicyConfigValidator {
  private constructor() {}

  /**
   * 校验 `FileConfig.contextPolicy`：结构 → 未知 key（段与阶梯两层）→ 布尔值。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 undefined。
   */
  public static validate(cfg: FileConfig): string | undefined {
    const raw = (cfg as Record<string, unknown>).contextPolicy;
    if (raw === undefined) return undefined;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return KernelTexts.get('contextPolicyConfigValidator.validate.result.1');
    }
    const section = raw as Record<string, unknown>;
    for (const key of Object.keys(section)) {
      if (!KNOWN_SECTION_KEYS.has(key)) {
        return KernelTexts.get('contextPolicyConfigValidator.validate.result.2', {
          arg0: key,
          arg1: [...KNOWN_SECTION_KEYS].join(' / '),
        });
      }
    }
    if (section['degradeLadder'] !== undefined) {
      const ladder = section['degradeLadder'];
      if (typeof ladder !== 'object' || ladder === null || Array.isArray(ladder)) {
        return KernelTexts.get('contextPolicyConfigValidator.validate.result.3');
      }
      for (const key of Object.keys(ladder as Record<string, unknown>)) {
        if (!KNOWN_LADDER_KEYS.has(key)) {
          return KernelTexts.get('contextPolicyConfigValidator.validate.result.4', { arg0: key });
        }
        const value = (ladder as Record<string, unknown>)[key]!;
        if (typeof value !== 'boolean') {
          return KernelTexts.get('contextPolicyConfigValidator.validate.result.5', { arg0: key });
        }
      }
    }
    return undefined;
  }

  /**
   * 解析段为运行时形状（与 validate 同源；用户键逐键覆盖出厂缺省）。
   * @param config 用户段（可 undefined = 全默认 + 两级全关）。
   * @returns 组装直用的解析结论。
   */
  public static resolve(config?: ContextPolicyConfig): ResolvedContextPolicy {
    return {
      degradeLadder: {
        shapersAggressive: config?.degradeLadder?.shapersAggressive ?? FACTORY.degradeLadder.shapersAggressive,
        compactionForce: config?.degradeLadder?.compactionForce ?? FACTORY.degradeLadder.compactionForce,
      },
    };
  }
}
