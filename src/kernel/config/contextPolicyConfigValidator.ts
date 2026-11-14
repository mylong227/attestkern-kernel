/**
 * `contextPolicy` 配置段严格校验（M63，fail-closed）。
 *
 * 校验逻辑收敛到 {@link ConfigSectionGuard}（P2-7：段校验器家族去重——规格即数据，
 * 嵌套段 `degradeLadder` 由组合子递归处理）；本类保留段规格、`configError` 注册项与
 * `resolve`（校验与解析同源：缺省两级全关 = 当前行为显式快照）。
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FileConfig } from './configFile.ts';
import type { ContextPolicyConfig } from '../../contracts/ports/config/contextPolicyConfig.ts';
import { ConfigSectionGuard, type SectionSpec } from './configSectionGuard.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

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

/** 段规格（声明式；嵌套段 `degradeLadder` 由组合子递归，路径 `contextPolicy.degradeLadder.*`）。 */
const SPEC: SectionSpec = {
  name: 'contextPolicy',
  keys: ['degradeLadder', 'cacheGuard'],
  fields: {
    degradeLadder: {
      kind: 'nestedObject',
      keys: ['shapersAggressive', 'compactionForce'],
      fields: { shapersAggressive: { kind: 'boolean' }, compactionForce: { kind: 'boolean' } },
    },
    cacheGuard: {
      kind: 'nestedObject',
      keys: ['hitRateFloor'],
      fields: { hitRateFloor: { kind: 'openInterval01' } },
    },
  },
};

/** 上下文工程策略校验器（无状态，可并发复用）。 */
export class ContextPolicyConfigValidator {
  private constructor() {}

  /**
   * 校验 `FileConfig.contextPolicy`：结构 → 未知 key（段与阶梯两层）→ 布尔值。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 undefined。
   */
  public static validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validate(SPEC, (cfg as Record<string, unknown>).contextPolicy);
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
      cacheGuard: {
        hitRateFloor: config?.cacheGuard?.hitRateFloor,
      },
    };
  }
}

/** 解析结论（StepContextBuilder / Agent 消费的运行时形状；阶梯两级全 false + 无门限 = 当前行为快照）。 */
export interface ResolvedContextPolicy {
  readonly degradeLadder: { readonly shapersAggressive: boolean; readonly compactionForce: boolean };
  /** 缓存守卫：命中率门限（0,1 开区间；undefined = off）。 */
  readonly cacheGuard: { readonly hitRateFloor: number | undefined };
}
