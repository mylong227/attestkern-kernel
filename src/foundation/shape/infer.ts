/** foundation 归属（阶段3步骤3.4-a）：形状推断类型（Infer），零依赖纯算法叶子，不碰 I/O/env/时钟/业务实现。 */

/** 从组合子提取已收窄的类型（objectOf 推断用）。 */
export type Infer<C> = C extends (value: unknown) => value is infer T ? T : never;
