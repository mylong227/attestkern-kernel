/**
 * `contextPolicy` 配置段严格校验（M63，fail-closed）。
 *
 * 校验逻辑收敛到 {@link ConfigSectionGuard}（P2-7：段校验器家族去重——规格即数据，
 * 嵌套段 `degradeLadder` 由组合子递归处理）；本类保留段规格、`configError` 注册项与
 * `resolve`（校验与解析同源：缺省两级全关 = 当前行为显式快照）。
 */

import type { ContextPolicyConfig } from '../../contracts/ports/config/contextPolicyConfig.ts';
import type { ResolvedContextPolicy } from '../../contracts/ports/config/resolvedContextPolicy.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard, type SectionSpec } from './configSectionGuard.ts';
import type { FactoryDefaults } from "./contextPolicyConfigValidator/factoryDefaults.ts";
import { Shape } from '../../foundation/shape/shape.ts';

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY: FactoryDefaults = ConfigSectionGuard.loadDefaults(
  'kernel/context-policy',
  Shape.objectOf({
    degradeLadder: Shape.objectOf({
      shapersAggressive: Shape.isBoolean,
      compactionForce: Shape.isBoolean,
    }),
  }),
  '需要 degradeLadder.shapersAggressive / compactionForce 布尔值',
);

/** 段规格（声明式；嵌套段 `degradeLadder` 由组合子递归，路径 `contextPolicy.degradeLadder.*`）。 */
const SPEC: SectionSpec = {
  name: 'contextPolicy',
  fields: {
    degradeLadder: {
      kind: 'nestedObject',
      fields: { shapersAggressive: { kind: 'boolean' }, compactionForce: { kind: 'boolean' } },
    },
    cacheGuard: {
      kind: 'nestedObject',
      fields: { hitRateFloor: { kind: 'openInterval01' } },
    },
  },
};

/** 上下文工程策略校验器（无状态，可并发复用）。 */
export class ContextPolicyConfigValidator {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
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
/** 值对象真源已迁 contracts/ports/config（阶段4-d-6-a，ADR-007）；此处 re-export 为过渡委托（阶段5退役）。 */
export type { ResolvedContextPolicy } from "../../contracts/ports/config/resolvedContextPolicy.ts";
