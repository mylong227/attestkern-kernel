import type { DependencyEdge } from "./dependencyEdge.ts";

/** 拆分规格（评测基准的期望值）。 */
export interface DecompositionSpec {
  /** 必须覆盖的步骤 key（与 `step.id` 精确匹配，或经 `aliases` 映射到真实 id）。 */
  readonly requiredKeys: readonly string[];
  /** 必须满足的依赖边（`from` 先于 `to`；端点可写 key 或真实 id）。 */
  readonly dependencyEdges: readonly DependencyEdge[];
  /** 允许的最大步骤数（超出部分计为冗余）。 */
  readonly maxSteps: number;
  /**
   * 真实命名兼容：逻辑 key → 可接受的步骤 id 列表。
   *
   * 计划常用 `1-读取配置` / `impl-loader` 这类真实 id，而规格 key 是抽象名；
   * 没有别名时 coverage 只能按 id 精确匹配，会把合法计划判成 0 覆盖（R10 review P1）。
   */
  readonly aliases?: Readonly<Record<string, readonly string[]>> | undefined;
}
