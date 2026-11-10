/**
 * `calibratedAutonomy` 配置段严格校验（M45，fail-closed）。
 *
 * 与 `interjectionConfigValidator` 同形：独立类 + `configError` 注册项；返回**错误消息
 * 字符串**（合法则 undefined）而非抛 `ConfigError`，从根上避免循环依赖。
 *
 * 校验与运行时解析**同源**（`resolve` 静态方法同处一类）：配置层说合法、运行时必须同样
 * 合法——否则出现「配置层放行、运行时抛错」的双口径。
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FileConfig } from './configFile.ts';
import type { CalibratedAutonomyConfig } from '../../contracts/ports/config/calibratedAutonomyConfig.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 段允许的 key 全集。 */
const KNOWN_SECTION_KEYS: ReadonlySet<string> = new Set(['enabled', 'alpha', 'minCalibration']);

/** alpha 子键全集（与 `CalibrationEffectClass` 三类一一对应）。 */
const ALPHA_KEYS: ReadonlySet<string> = new Set(['readOnly', 'stateMutating', 'privilegedActuate']);

/** 出厂缺省（defaults/kernel/calibratedAutonomy.json 的形状）。 */
interface FactoryDefaults {
  readonly alpha: Readonly<Record<string, number>>;
  readonly minCalibration: number;
}

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY = (() => {
  const file = fileURLToPath(new URL('../../../defaults/kernel/calibratedAutonomy.json', import.meta.url));
  if (!existsSync(file)) {
    throw new Error(KernelTexts.get('calibratedAutonomyConfigValidator.factory.error.1'));
  }
  const raw = JSON.parse(readFileSync(file, 'utf8')) as FactoryDefaults;
  if (raw.alpha === undefined || typeof raw.minCalibration !== 'number') {
    throw new Error(KernelTexts.get('calibratedAutonomyConfigValidator.factory.error.2'));
  }
  return raw;
})();

/** 解析结论（组装直用形状）。 */
export interface ResolvedCalibratedAutonomy {
  readonly enabled: boolean;
  readonly alpha: Readonly<Record<'READ_ONLY' | 'STATE_MUTATING' | 'PRIVILEGED_ACTUATE', number>>;
  readonly minCalibration: number;
}

/** 校准自主性配置校验器（无状态，可并发复用）。 */
export class CalibratedAutonomyConfigValidator {
  private constructor() {}

  /**
   * 校验 `FileConfig.calibratedAutonomy`：结构 → 未知 key → 布尔 → α 区间（0,1 开区间）→
   * minCalibration 正整数。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 undefined。
   */
  public static validate(cfg: FileConfig): string | undefined {
    const raw = (cfg as Record<string, unknown>).calibratedAutonomy;
    if (raw === undefined) return undefined;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return KernelTexts.get('calibratedAutonomyConfigValidator.validate.result.1');
    }
    const section = raw as Record<string, unknown>;
    for (const key of Object.keys(section)) {
      if (!KNOWN_SECTION_KEYS.has(key)) {
        return KernelTexts.get('calibratedAutonomyConfigValidator.validate.result.2', {
          arg0: key,
          arg1: [...KNOWN_SECTION_KEYS].join(' / '),
        });
      }
    }
    if (section['enabled'] !== undefined && typeof section['enabled'] !== 'boolean') {
      return KernelTexts.get('calibratedAutonomyConfigValidator.validate.result.3');
    }
    if (section['alpha'] !== undefined) {
      const alpha = section['alpha'];
      if (typeof alpha !== 'object' || alpha === null || Array.isArray(alpha)) {
        return KernelTexts.get('calibratedAutonomyConfigValidator.validate.result.4');
      }
      for (const key of Object.keys(alpha as Record<string, unknown>)) {
        if (!ALPHA_KEYS.has(key)) {
          return KernelTexts.get('calibratedAutonomyConfigValidator.validate.result.5', { arg0: key });
        }
        const value = (alpha as Record<string, unknown>)[key]!;
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value >= 1) {
          return KernelTexts.get('calibratedAutonomyConfigValidator.validate.result.6', { arg0: key });
        }
      }
    }
    if (section['minCalibration'] !== undefined) {
      const value = section['minCalibration'];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        return KernelTexts.get('calibratedAutonomyConfigValidator.validate.result.7');
      }
    }
    return undefined;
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
