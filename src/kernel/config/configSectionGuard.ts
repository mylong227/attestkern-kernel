
import type { SectionFieldType } from "./configSectionGuard/sectionFieldType.ts";
export type { SectionFieldType } from "./configSectionGuard/sectionFieldType.ts";
export type { SectionSpec } from "./configSectionGuard/sectionSpec.ts";

import type { SectionSpec } from "./configSectionGuard/sectionSpec.ts";

/** 配置段守卫（纯静态类：规格数据进、错误消息出，无状态可并发复用）。 */
export class ConfigSectionGuard {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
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
      return `${spec.name} 应为对象`;
    }
    const section = raw as Record<string, unknown>;
    const allowedKeys = Object.keys(spec.fields);
    for (const key of Object.keys(section)) {
      if (!allowedKeys.includes(key)) {
        return `${spec.name} 含未知配置项 "${key}"（允许：${allowedKeys.join(' / ')}）`;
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
        : `${path} 必须是布尔值`;
    }
    if (type.kind === 'string') {
      return typeof value === 'string' && value.trim() !== ''
        ? undefined
        : `${path} 必须是非空字符串`;
    }
    if (type.kind === 'enum') {
      const allowed = type.values.map((entry) => `'${entry}'`).join(` 或 `);
      return typeof value === 'string' && type.values.includes(value)
        ? undefined
        : `${path} 必须为 ${allowed}`;
    }
    if (type.kind === 'positiveInt') {
      return typeof value === 'number' && Number.isInteger(value) && value >= 1
        ? undefined
        : `${path} 必须是正整数`;
    }
    if (type.kind === 'openInterval01') {
      return typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1
        ? undefined
        : `${path} 必须是 (0,1) 开区间内的数值`;
    }
    // nestedObject：子段结构与段结构同构（未知 key + 字段分派），复用同一套模板。
    const subSpec: SectionSpec = { name: path, fields: type.fields };
    return ConfigSectionGuard.validate(subSpec, value);
  }
}
