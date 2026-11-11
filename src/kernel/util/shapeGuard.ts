/**
 * 声明式形状守卫（fail-closed 外部输入的第一道闸）——**校验策略表达为数据**。
 *
 * ## 为什么是类 + 组合子，而不是每处手写 typeof 链
 *
 * 形状守卫的宿命是与类型定义同步演化：类型加字段、守卫忘加 ⇒ 静默放行；
 * 而手写嵌套 `.every` + 重复 cast 既难读又每处各写一遍（审计链曾有 5 份）。
 * {@link Shape} 用一组静态组合子把形状表达为 schema（组合子表）：
 * **读 schema 如读类型**，检查语义全仓只有这一份实现，改一处全链生效
 * （与 `RuntimeLimits` / `runtimeLimitsSchema.ts`「校验策略即数据」同一纪律）。
 *
 * 用法（守卫 = schema + 一行薄壳，薄壳上挂领域类型名）：
 *
 * ```ts
 * const packShape = Shape.objectOf({
 *   kind: Shape.literal('disclosure-pack'),
 *   version: Shape.literal(1),
 *   sessions: Shape.arrayOf(Shape.objectOf({ sessionId: Shape.isString })),
 * });
 * const isPackShape = (value: unknown): value is DisclosurePack => packShape(value);
 * ```
 *
 * 语义约定（与既有守卫逐条对齐，迁移不改变判定）：
 *  - `objectOf` 只核**声明的字段**（多余字段不拒）；缺键按 `undefined` 交给字段检查
 *    裁决——必填组合子天然拒绝，`optional`/`nullable` 显式放行（`nullable` 不放 undefined）；
 *  - `isObject` 排除数组（数组归 `arrayOf` 管）；`isInteger` 含类型与整性；
 *  - 组合子只做**形状**（结构与类型），不做语义（跨字段/范围/验签）——语义留在复核器。
 */

/** 形状检查：运行时收窄未知值为 T。 */
export type ShapeCheck<T> = (value: unknown) => value is T;

/** 从组合子提取已收窄的类型（objectOf 推断用）。 */
type Infer<C> = C extends (value: unknown) => value is infer T ? T : never;

/** 声明式形状组合子（纯静态：无状态、零依赖、可组合）。 */
export class Shape {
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
