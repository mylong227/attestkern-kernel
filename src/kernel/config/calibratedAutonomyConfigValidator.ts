import { z } from 'zod';
import type { CalibratedAutonomyConfig } from '../../contracts/ports/config/calibratedAutonomyConfig.ts';
import type { FactoryDefaults } from "./calibratedAutonomyConfigValidator/factoryDefaults.ts";
import type { ResolvedCalibratedAutonomy } from "./calibratedAutonomyConfigValidator/resolvedCalibratedAutonomy.ts";
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';
import { Shape } from '../../foundation/shape/shape.ts';

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY: FactoryDefaults = ConfigSectionGuard.loadDefaults(
  'kernel/calibratedAutonomy',
  Shape.objectOf({
    alpha: Shape.recordOf(Shape.isNumber),
    minCalibration: Shape.isNumber,
  }),
  '需要 alpha（三类单元的数值表）与 minCalibration',
);

const intervalError = '必须是 (0,1) 开区间内的数值';
const interval = z.number({ error: intervalError }).gt(0, intervalError).lt(1, intervalError).optional();

export const calibratedAutonomySchema = z.strictObject({
  enabled: z.boolean({ error: '必须是布尔值' }).optional(),
  alpha: z.strictObject({
    readOnly: interval,
    stateMutating: interval,
    privilegedActuate: interval,
  }, { error: '应为对象' }).readonly().exactOptional(),
  minCalibration: z.int({ error: '必须是正整数' }).positive('必须是正整数').optional(),
}, { error: '应为对象' }).readonly();

export class CalibratedAutonomyConfigValidator {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 校验 `FileConfig.calibratedAutonomy`：结构 → 未知 key（段与 α 两层）→ 布尔 →
   * α 区间（0,1 开区间）→ minCalibration 正整数。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 undefined。
   */
  public static validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validateSchema('calibratedAutonomy', calibratedAutonomySchema, cfg.calibratedAutonomy);
  }

  /**
   * 解析段为运行时形状（与 validate 同源；用户键逐键覆盖出厂缺省）。
   * @param config 用户段（可 undefined = 全默认 + off）。
   * @returns 组装直用的解析结论。
   */
  public static resolve(config?: CalibratedAutonomyConfig): ResolvedCalibratedAutonomy {
    const alpha = {
      READ_ONLY: config?.alpha?.readOnly ?? FACTORY.alpha['READ_ONLY']!,
      STATE_MUTATING: config?.alpha?.stateMutating ?? FACTORY.alpha['STATE_MUTATING']!,
      PRIVILEGED_ACTUATE: config?.alpha?.privilegedActuate ?? FACTORY.alpha['PRIVILEGED_ACTUATE']!,
    };
    return {
      enabled: config?.enabled === true,
      alpha,
      minCalibration: config?.minCalibration ?? FACTORY.minCalibration,
    };
  }
}
export type { ResolvedCalibratedAutonomy } from "./calibratedAutonomyConfigValidator/resolvedCalibratedAutonomy.ts";
