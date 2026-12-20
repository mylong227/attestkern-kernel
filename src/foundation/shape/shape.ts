/** foundation 归属（阶段3步骤3.4-a）：形状守卫（Shape），零依赖纯算法叶子，不碰 I/O/env/时钟/业务实现。 */
import type { Infer } from "./infer.ts";
import type { ShapeCheck } from "./shapeCheck.ts";

/** 声明式形状组合子（纯静态：无状态、零依赖、可组合）。 */
export class Shape {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  private constructor() {}
  /** 字符串。 */
  public static isString(value: unknown): value is string {
    return typeof value === 'string';
  }

  /** 有限数字（排除 NaN / ±Infinity；范围与跨字段语义留给复核器）。 */
  public static isNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
  }

  /** 布尔。 */
  public static isBoolean(value: unknown): value is boolean {
    return typeof value === 'boolean';
  }

  /** 整数（类型 + 整性）。 */
  public static isInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value);
  }

  /** 非负整数（条数/下标/序号的审计语义）。 */
  public static isNonNegativeInt(value: unknown): value is number {
    return Shape.isInteger(value) && value >= 0;
  }

  /** 普通 JSON 对象（非 null、非数组）。 */
  public static isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  /** 数组（元素逐个交给 `arrayOf`；此处不核元素）。 */
  public static isArray(value: unknown): value is unknown[] {
    return Array.isArray(value);
  }

  /** 字面量 / 枚举：`literal(1)` 单值，`literal('EdDSA', 'ES256')` 枚举。 */
  public static literal<C extends string | number | boolean>(
    ...constants: readonly C[]
  ): ShapeCheck<C> {
    return (value): value is C => (constants as readonly unknown[]).includes(value);
  }

  /** 满足正则的字符串（hex 根、id 形态等）。 */
  public static matching(pattern: RegExp): ShapeCheck<string> {
    return (value): value is string => typeof value === 'string' && pattern.test(value);
  }

  /** 数组且每个元素都过 `item`。 */
  public static arrayOf<T>(item: ShapeCheck<T>): ShapeCheck<T[]> {
    return (value): value is T[] => Array.isArray(value) && value.every((entry) => item(entry));
  }

  /**
   * 非空数组且每个元素都过 `item`（2026-12-12 CR4）。
   *
   * 为什么需要：`arrayOf` 只查元素类型，`[]` 一样通过。文案表里一行没有的数组会让整段
   * 提示词静默变空（`TextCatalog.render` 的 `join` 结果为空串），而文案目录的承诺是
   * fail-closed——「提示看着还在、实际已经空了」正是本仓禁止的假绿。
   * @param item 元素守卫。
   * @returns 非空数组守卫。
   */
  public static nonEmptyArrayOf<T>(item: ShapeCheck<T>): ShapeCheck<T[]> {
    return (value): value is T[] =>
      Array.isArray(value) && value.length > 0 && value.every((entry) => item(entry));
  }

  /** 字符串键对象且每个值都过 `item`（如文案表、名称表）。 */
  public static recordOf<T>(item: ShapeCheck<T>): ShapeCheck<Record<string, T>> {
    return (value): value is Record<string, T> =>
      Shape.isObject(value) && Object.values(value).every((entry) => item(entry));
  }

  /** 字段可缺席或为 `undefined`。 */
  public static optional<T>(item: ShapeCheck<T>): ShapeCheck<T | undefined> {
    return (value): value is T | undefined => value === undefined || item(value);
  }

  /** 字段可显式为 `null`（回执未签名形态）；`undefined`/缺键仍被拒。 */
  public static nullable<T>(item: ShapeCheck<T>): ShapeCheck<T | null> {
    return (value): value is T | null => value === null || item(value);
  }

  /**
   * 对象且每个声明字段都过对应检查。
   * 返回类型按 schema 推断（`{ [K in Fields]: Infer<Fields[K]> }`），schema 即类型表。
   */
  public static objectOf<Fields extends Record<string, ShapeCheck<unknown>>>(
    fields: Fields,
  ): ShapeCheck<{ [K in keyof Fields]: Infer<Fields[K]> }> {
    return (value): value is { [K in keyof Fields]: Infer<Fields[K]> } => {
      if (!Shape.isObject(value)) return false;
      return Object.entries(fields).every(([key, check]) => check(value[key]));
    };
  }
}
