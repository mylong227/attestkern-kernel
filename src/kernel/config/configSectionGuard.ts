import { KernelTexts } from '../util/kernelTexts.ts';

/**
 * 配置段守卫组合子（P2-7 收敛）：把「未知 key 拒绝 + 字段类型分派」从手写 typeof 链
 * 收敛为**声明式规格数据 + 单一实现**。
 *
 * 背景：段配置校验器家族（calibratedAutonomy / retrievalContext / semanticRecall /
 * contextPolicy / …）各自手写同一形态的循环——「同逻辑第二份」信号成立后按本仓纪律收敛。
 * 迁移范围：R5 新增的三个校验器（`retrievalContext` / `semanticRecall` / `contextPolicy`）；
 * `calibratedAutonomy` 保持既有实现（其「含未知类」措辞被 M45 判据钉住，迁移属另一工作项）。
 *
 * 错误文案走**通用模板**（`configSectionGuard.*`），最终字符串与迁移前逐字一致
 * （路径即 `{段名}.{子段}.{字段}`），既有测试的 regex 断言不受影响。
 */

/** 字段类型规格（声明式；组合子按 kind 分派校验）。 */
export type SectionFieldType =
  | { readonly kind: 'boolean' }
  | { readonly kind: 'string' }
  | { readonly kind: 'enum'; readonly values: readonly string[] }
  | { readonly kind: 'positiveInt' }
  | { readonly kind: 'openInterval01' }
  | { readonly kind: 'nestedObject'; readonly fields: Readonly<Record<string, SectionFieldType>> };

/** 段规格：段名 + 字段规格表（允许 key 全集由 `Object.keys(fields)` **派生**——单一来源，防漂移）。 */
export interface SectionSpec {
  /** 段名（错误文案路径前缀，如 `retrievalContext`）。 */
  readonly name: string;
  /** 字段规格表（键即允许 key 全集；review-r6 P2-7：keys 不再单独维护）。 */
  readonly fields: Readonly<Record<string, SectionFieldType>>;
}

/** 配置段守卫（纯静态类：规格数据进、错误消息出，无状态可并发复用）。 */
export class ConfigSectionGuard {
  private constructor() {}

  /**
   * 校验一个段：结构（对象）→ 未知 key → 逐字段类型分派（含一层嵌套段递归）。
   * @param spec 段规格。
   * @param raw 段原始值（可 undefined——调用方自行决定「未配置 = 合法」）。
   * @returns 首个错误消息；全部合法（含 raw 为 undefined）时 undefined。
   */
  public static validate(spec: SectionSpec, raw: unknown): string | undefined {
    if (raw === undefined) {
      return undefined;
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return KernelTexts.get('configSectionGuard.result.notObject', { arg0: spec.name });
    }
    const section = raw as Record<string, unknown>;
    const allowedKeys = Object.keys(spec.fields);
    for (const key of Object.keys(section)) {
      if (!allowedKeys.includes(key)) {
        return KernelTexts.get('configSectionGuard.result.unknownKey', {
          arg0: spec.name,
          arg1: key,
          arg2: allowedKeys.join(' / '),
        });
      }
    }
    for (const [key, fieldType] of Object.entries(spec.fields)) {
      const error = ConfigSectionGuard.validateField(`${spec.name}.${key}`, fieldType, section[key]);
      if (error !== undefined) {
        return error;
      }
    }
    return undefined;
  }

  /**
   * 单字段校验（按类型分派；嵌套段递归一层）。
   * @param path 字段路径（错误文案前缀）。
   * @param type 字段类型规格。
   * @param value 字段值（可 undefined = 未配置，合法）。
   * @returns 首个错误消息；合法时 undefined。
   */
  private static validateField(path: string, type: SectionFieldType, value: unknown): string | undefined {
    if (value === undefined) {
      return undefined;
    }
    if (type.kind === 'boolean') {
      return typeof value === 'boolean'
        ? undefined
        : KernelTexts.get('configSectionGuard.result.mustBeBoolean', { arg0: path });
    }
    if (type.kind === 'string') {
      return typeof value === 'string' && value.trim() !== ''
        ? undefined
        : KernelTexts.get('configSectionGuard.result.mustBeString', { arg0: path });
    }
    if (type.kind === 'enum') {
      const allowed = type.values.map((entry) => `'${entry}'`).join(KernelTexts.get('configSectionGuard.enum.joiner'));
      return typeof value === 'string' && type.values.includes(value)
        ? undefined
        : KernelTexts.get('configSectionGuard.result.mustBeEnum', { arg0: path, arg1: allowed });
    }
    if (type.kind === 'positiveInt') {
      return typeof value === 'number' && Number.isInteger(value) && value >= 1
        ? undefined
        : KernelTexts.get('configSectionGuard.result.mustBePositiveInt', { arg0: path });
    }
    if (type.kind === 'openInterval01') {
      return typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1
        ? undefined
        : KernelTexts.get('configSectionGuard.result.mustBeOpenInterval01', { arg0: path });
    }
    // nestedObject：子段结构与段结构同构（未知 key + 字段分派），复用同一套模板。
    const subSpec: SectionSpec = { name: path, fields: type.fields };
    return ConfigSectionGuard.validate(subSpec, value);
  }
}
