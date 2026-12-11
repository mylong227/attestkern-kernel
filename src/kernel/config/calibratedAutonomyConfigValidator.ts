/**
 * `calibratedAutonomy` 配置段严格校验（M45，fail-closed）。
 *
 * 校验逻辑收敛到 {@link ConfigSectionGuard}（R6 附带减法：段校验器家族去重的最后一员——
 * 规格即数据，嵌套段 `alpha` 由组合子递归处理）；本类保留段规格、`configError` 注册项与
 * `resolve`（校验与运行时解析**同源**：配置层说合法、运行时必须同样合法）。
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CalibratedAutonomyConfig } from '../../contracts/ports/config/calibratedAutonomyConfig.ts';
import type { FactoryDefaults } from "./calibratedAutonomyConfigValidator/factoryDefaults.ts";
import type { ResolvedCalibratedAutonomy } from "./calibratedAutonomyConfigValidator/resolvedCalibratedAutonomy.ts";
import type { FileConfig } from './configFile.ts';
import { ConfigSectionGuard, type SectionSpec } from './configSectionGuard.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY = (() => {
  const file = fileURLToPath(new URL('../../../defaults/kernel/calibratedAutonomy.json', import.meta.url));
  // 模块加载期守卫：仓内 defaults/*.json 恒存在且形状合法，损坏属发布包完整性故障（单测不可构造）
  /* v8 ignore start */
  if (!existsSync(file)) {
    throw new AttestError(ErrorCode.INVALID_ARGUMENT, `defaults/kernel/calibratedAutonomy.json 缺失（安全默认档不允许静默降级）`);
  }
  /* v8 ignore stop */
  const raw = JSON.parse(readFileSync(file, 'utf8')) as FactoryDefaults;
  // 模块加载期守卫：仓内 defaults/*.json 恒存在且形状合法，损坏属发布包完整性故障（单测不可构造）
  /* v8 ignore start */
  if (raw.alpha === undefined || typeof raw.minCalibration !== 'number') {
    throw new AttestError(ErrorCode.INVALID_ARGUMENT, `defaults/kernel/calibratedAutonomy.json 形状非法（需要 alpha 与 minCalibration）`);
  }
  /* v8 ignore stop */
  return raw;
})();

/** 段规格（声明式；嵌套段 `alpha` 由组合子递归，路径 `calibratedAutonomy.alpha.*`）。 */
const SPEC: SectionSpec = {
  name: 'calibratedAutonomy',
  fields: {
    enabled: { kind: 'boolean' },
    alpha: {
      kind: 'nestedObject',
      fields: {
        readOnly: { kind: 'openInterval01' },
        stateMutating: { kind: 'openInterval01' },
        privilegedActuate: { kind: 'openInterval01' },
      },
    },
    minCalibration: { kind: 'positiveInt' },
  },
};

/** 校准自主性配置校验器（无状态，可并发复用）。 */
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
    return ConfigSectionGuard.validate(SPEC, (cfg as Record<string, unknown>).calibratedAutonomy);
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
