/** foundation 归属（阶段3步骤3.4-a）：形状检查类型（ShapeCheck），零依赖纯算法叶子，不碰 I/O/env/时钟/业务实现。 */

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
