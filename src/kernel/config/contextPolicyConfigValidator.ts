import { z } from 'zod';
import type { ContextPolicyConfig } from '../../contracts/ports/config/contextPolicyConfig.ts';
import type { ResolvedContextPolicy } from '../../contracts/ports/config/resolvedContextPolicy.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';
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

const intervalError = '必须是 (0,1) 开区间内的数值';

export const contextPolicySchema = z.strictObject({
  degradeLadder: z.strictObject({
    shapersAggressive: z.boolean({ error: '必须是布尔值' }).optional(),
    compactionForce: z.boolean({ error: '必须是布尔值' }).optional(),
  }, { error: '应为对象' }).readonly().optional(),
  cacheGuard: z.strictObject({
    hitRateFloor: z.number({ error: intervalError }).gt(0, intervalError).lt(1, intervalError).optional(),
  }, { error: '应为对象' }).readonly().optional(),
}, { error: '应为对象' }).readonly();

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
    return ConfigSectionGuard.validateSchema('contextPolicy', contextPolicySchema, cfg.contextPolicy);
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
