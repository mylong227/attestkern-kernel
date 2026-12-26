
import type { ZodType } from 'zod';
import type { SectionFieldType } from "./configSectionGuard/sectionFieldType.ts";
import type { ShapeCheck } from '../../foundation/shape/shapeCheck.ts';
import { builtinDefaults } from '../util/api/defaults.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
export type { SectionFieldType } from "./configSectionGuard/sectionFieldType.ts";
export type { SectionSpec } from "./configSectionGuard/sectionSpec.ts";

import type { SectionSpec } from "./configSectionGuard/sectionSpec.ts";

/** 配置段守卫（纯静态类：规格数据进、错误消息出，无状态可并发复用）。 */
export class ConfigSectionGuard {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /** 文件入口沿用带段名和数组下标的首错提示，规则与启动切片共用。 */
  public static validateSchema(name: string, schema: ZodType, value: unknown): string | undefined {
    if (value === undefined) return undefined;
    const result = schema.safeParse(value);
    if (result.success) return undefined;
    const [issue] = result.error.issues;
    if (!issue) return `${name} 配置非法`;
    // 整个字符串列表的类型错误指向字段，规则对象的错误保留具体下标。
    const listItem = issue.code === 'invalid_type' && issue.expected === 'string' && typeof issue.path.at(-1) === 'number';
    const path = name + (listItem ? issue.path.slice(0, -1) : issue.path).map(key =>
      typeof key === 'number' ? `[${key}]` : `.${String(key)}`,
    ).join('');
    if (issue.code === 'unrecognized_keys') {
      const label = name === 'ssrfPolicy' ? '未知 key' : '未知配置项';
      return `${path} 含${label} "${issue.keys[0]}"`;
    }
    return `${path} ${issue.message}`;
  }

  /**
   * 读取出厂默认值数据文件并做形状守卫（模块加载期调用：缺失/非法即抛，安全默认档不静默降级）。
   *
   * 2026-12-12 CR P2-9：四个段校验器此前各写一份「existsSync + readFileSync + JSON.parse +
   * 形状守卫 + v8 ignore」的 IIFE（第二份即收敛信号）。现在统一走 `builtinDefaults`
   * （包根定位 + 结果缓存 + 缺失/坏 JSON 的 fail-closed 已由它保证），本方法只追加形状守卫。
   * @param name `defaults/` 下的相对文件名（不含 `.json`，如 `kernel/context-policy`）。
   * @param shape 形状守卫（同时充当类型收窄）。
   * @param shapeHint 形状非法时的修复提示。
   * @returns 已收窄的默认值对象。
   * @throws AttestError 文件缺失、JSON 非法或形状不符时（`CONFIG_ERROR`）。
   */
  public static loadDefaults<T>(name: string, shape: ShapeCheck<T>, shapeHint: string): T {
    const raw = builtinDefaults.json(name);
    if (!shape(raw)) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, `defaults/${name}.json 形状非法（${shapeHint}）`);
    }
    return raw;
  }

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
