/**
 * 问题拆分质量基准（R10/B1）——把「计划拆得好不好」变成**确定性、零模型**的分数。
 *
 * ## 为什么需要独立口径
 *
 * 「拆分质量」此前只能靠人读计划：同一模型换提示词，计划看起来都合理，却没人能回答
 * 覆盖少了哪一块、多拆了几步、依赖有没有倒置。本类只做**可复算**的机械判定：
 *
 *  - `coverage`：规格要求的 key 是否都出现在计划里（按 `step.id` 精确匹配）；
 *  - `redundancy`：超过 `maxSteps` 的超量步骤占计划步数的比例
 *    （细则逐条列在 `details.excessStepIds`）；
 *  - `orderViolations`：依赖边倒置 + 依赖端点缺失的**契约违规总数**
 *    （`details.orderViolationEdges` / `details.unmetEdges` 逐条列出）；
 *  - `score`：三段加权（0.6 / 0.2 / 0.2）。冗余按**超量步数**扣分（每步扣冗余权重的一半，
 *    两步扣满），依赖违规按二元判据扣分；三处全满足时恒等于 1。
 *
 * ## fail-closed 分层（AGENTS §6/§13）
 *
 * 形状守卫（`Shape` schema）先拒掉结构不合法的外部 JSON；语义复核再拒掉重复 id、
 * 未知依赖、自依赖、非法 `maxSteps`。任一层不通过都返回 `score = 0` + 机读问题码，
 * **不抛裸异常**，避免脚本把「输入坏了」误读成「计划得分低」。
 *
 * 纯逻辑、无 IO：夹具加载与表格打印在 `scripts/eval/decompositionBench.mjs`。
 */
import { Shape } from '../../foundation/shape/shape.ts';
export type { DecompositionDetails } from "./decompositionBench/decompositionDetails.ts";
export type { DecompositionIssue } from "./decompositionBench/decompositionIssue.ts";
export type { DecompositionIssueCode } from "./decompositionBench/decompositionIssueCode.ts";
export type { DecompositionPlan } from "./decompositionBench/decompositionPlan.ts";
export type { DecompositionScore } from "./decompositionBench/decompositionScore.ts";
export type { DecompositionSpec } from "./decompositionBench/decompositionSpec.ts";
export type { DecompositionStep } from "./decompositionBench/decompositionStep.ts";
export type { DependencyEdge } from "./decompositionBench/dependencyEdge.ts";

import type { DecompositionPlan } from "./decompositionBench/decompositionPlan.ts";
import type { DependencyEdge } from "./decompositionBench/dependencyEdge.ts";
import type { DecompositionSpec } from "./decompositionBench/decompositionSpec.ts";
import type { DecompositionIssue } from "./decompositionBench/decompositionIssue.ts";
import type { DecompositionScore } from "./decompositionBench/decompositionScore.ts";

/**
 * 拆分质量评分器（纯静态、无状态、无 IO）。
 *
 * 用法：
 *
 * ```ts
 * const verdict = DecompositionBench.score(plan, spec);
 * if (!verdict.details.ok) {
 *   // 输入坏了：verdict.details.issues 里有机读问题码
 * }
 * ```
 */
export class DecompositionBench {
  /** 评分权重：覆盖优先，其次冗余与依赖顺序。 */
  private static readonly WEIGHTS = { coverage: 0.6, redundancy: 0.2, order: 0.2 } as const;

  /** 步骤形状（`dependsOn` 可缺席）。 */
  private static readonly STEP_SHAPE = Shape.objectOf({
    id: Shape.isString,
    title: Shape.isString,
    dependsOn: Shape.optional(Shape.arrayOf(Shape.isString)),
  });

  /** 计划形状。 */
  private static readonly PLAN_SHAPE = Shape.objectOf({
    steps: Shape.arrayOf(DecompositionBench.STEP_SHAPE),
  });

  /** 依赖边形状。 */
  private static readonly EDGE_SHAPE = Shape.objectOf({
    from: Shape.isString,
    to: Shape.isString,
  });

  /** 规格形状（`maxSteps` 只做整数/非负形状判定，正值语义在复核层）。 */
  private static readonly SPEC_SHAPE = Shape.objectOf({
    requiredKeys: Shape.arrayOf(Shape.isString),
    dependencyEdges: Shape.arrayOf(DecompositionBench.EDGE_SHAPE),
    maxSteps: Shape.isNonNegativeInt,
    aliases: Shape.optional(Shape.recordOf(Shape.arrayOf(Shape.isString))),
  });

  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 对一份计划按规格打分。
   *
   * 形状不合法或语义不合法时走 fail-closed：`score = 0`、`details.ok = false`，
   * 问题码逐条放进 `details.issues`（不抛异常）。
   *
   * @param plan 计划（外部 JSON 可为 unknown）。
   * @param spec 规格（外部 JSON 可为 unknown）。
   * @returns 覆盖率 / 冗余 / 依赖违规 / 总分与逐条明细。
   */
  public static score(plan: unknown, spec: unknown): DecompositionScore {
    if (!DecompositionBench.PLAN_SHAPE(plan)) {
      return DecompositionBench.rejected([{ code: 'PLAN_SHAPE_INVALID' }]);
    }
    if (!DecompositionBench.SPEC_SHAPE(spec)) {
      return DecompositionBench.rejected([{ code: 'SPEC_SHAPE_INVALID' }]);
    }
    return DecompositionBench.evaluate(plan, spec);
  }

  /**
   * 语义复核 + 评分（调用前形状已通过）。
   *
   * @param plan 已通过形状守卫的计划。
   * @param spec 已通过形状守卫的规格。
   * @returns 评分结果（语义不合法时仍走 fail-closed）。
   */
  private static evaluate(plan: DecompositionPlan, spec: DecompositionSpec): DecompositionScore {
    const issues = DecompositionBench.semanticIssues(plan, spec);
    if (issues.length > 0) return DecompositionBench.rejected(issues);

    const position = DecompositionBench.positionOf(plan);
    const aliases = DecompositionBench.aliasesOf(spec);
    const coveredKeys = spec.requiredKeys.filter(
      (key) => DecompositionBench.resolveId(key, position, aliases) !== undefined,
    );
    const missingKeys = spec.requiredKeys.filter(
      (key) => DecompositionBench.resolveId(key, position, aliases) === undefined,
    );

    const excess = Math.max(0, plan.steps.length - spec.maxSteps);
    const excessStepIds = plan.steps.slice(spec.maxSteps).map((step) => step.id);

    const edges = DecompositionBench.edgesOf(plan, spec);
    const unmetEdges: DependencyEdge[] = [];
    const orderViolationEdges: DependencyEdge[] = [];
    for (const edge of edges) {
      const fromId = DecompositionBench.resolveId(edge.from, position, aliases) ?? edge.from;
      const toId = DecompositionBench.resolveId(edge.to, position, aliases) ?? edge.to;
      const fromPosition = position.get(fromId);
      const toPosition = position.get(toId);
      if (fromPosition === undefined || toPosition === undefined) {
        unmetEdges.push(edge);
      } else if (fromPosition > toPosition) {
        orderViolationEdges.push(edge);
      }
    }

    const coverage = coveredKeys.length / spec.requiredKeys.length;
    const redundancy = excess === 0 ? 0 : excess / plan.steps.length;
    const redundancyScore = Math.max(0, 1 - excess * 0.5);
    const orderViolations = orderViolationEdges.length + unmetEdges.length;
    const orderScore = orderViolations === 0 ? 1 : 0;
    const score = DecompositionBench.round3(
      coverage * DecompositionBench.WEIGHTS.coverage +
        redundancyScore * DecompositionBench.WEIGHTS.redundancy +
        orderScore * DecompositionBench.WEIGHTS.order,
    );

    return {
      coverage: DecompositionBench.round3(coverage),
      redundancy: DecompositionBench.round3(redundancy),
      orderViolations,
      score,
      details: {
        ok: true,
        issues: [],
        coveredKeys,
        missingKeys,
        excessStepIds,
        orderViolationEdges,
        unmetEdges,
      },
    };
  }

  /**
   * 语义问题（跨字段/跨端点）：重复 id、未知依赖、自依赖、非法规格。
   *
   * @param plan 形状合法的计划。
   * @param spec 形状合法的规格。
   * @returns 问题列表（空 = 通过）。
   */
  private static semanticIssues(
    plan: DecompositionPlan,
    spec: DecompositionSpec,
  ): readonly DecompositionIssue[] {
    const issues: DecompositionIssue[] = [];
    const ids = new Set<string>();
    for (const step of plan.steps) {
      if (ids.has(step.id)) issues.push({ code: 'DUPLICATE_STEP_ID', stepId: step.id });
      ids.add(step.id);
    }
    for (const step of plan.steps) {
      for (const dependencyId of step.dependsOn ?? []) {
        if (dependencyId === step.id) {
          issues.push({ code: 'SELF_DEPENDENCY', stepId: step.id, dependencyId });
        } else if (!ids.has(dependencyId)) {
          issues.push({ code: 'UNKNOWN_DEPENDENCY', stepId: step.id, dependencyId });
        }
      }
    }
    if (spec.maxSteps <= 0) issues.push({ code: 'SPEC_MAX_STEPS_INVALID' });
    if (spec.requiredKeys.length === 0) issues.push({ code: 'SPEC_REQUIRED_KEYS_EMPTY' });
    const requiredKeys = new Set<string>();
    for (const key of spec.requiredKeys) {
      if (requiredKeys.has(key)) issues.push({ code: 'DUPLICATE_REQUIRED_KEY', stepId: key });
      requiredKeys.add(key);
    }
    for (const edge of spec.dependencyEdges) {
      if (edge.from === edge.to) {
        issues.push({ code: 'SELF_DEPENDENCY', stepId: edge.from, dependencyId: edge.to });
      }
    }
    return issues;
  }

  /**
   * 合并规格依赖边与计划自声明依赖（按 `from → to` 去重，保持首次出现顺序）。
   *
   * 规格与计划双写同一条边是常见形态；合并去重避免同一条违规被计两次。
   *
   * @param plan 形状合法的计划。
   * @param spec 形状合法的规格。
   * @returns 去重后的依赖边。
   */
  private static edgesOf(
    plan: DecompositionPlan,
    spec: DecompositionSpec,
  ): readonly DependencyEdge[] {
    const candidates: DependencyEdge[] = [...spec.dependencyEdges];
    for (const step of plan.steps) {
      for (const dependencyId of step.dependsOn ?? []) {
        candidates.push({ from: dependencyId, to: step.id });
      }
    }
    const edges: DependencyEdge[] = [];
    const seen = new Set<string>();
    for (const edge of candidates) {
      const key = DecompositionBench.edgeKey(edge);
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push(edge);
    }
    return edges;
  }

  /**
   * 步骤 id → 下标。
   *
   * @param plan 形状合法且已通过语义校验的计划。
   * @returns id 到执行顺序下标的映射。
   */
  private static positionOf(plan: DecompositionPlan): ReadonlyMap<string, number> {
    const position = new Map<string, number>();
    for (let index = 0; index < plan.steps.length; index += 1) {
      const step = plan.steps[index];
      if (step !== undefined) position.set(step.id, index);
    }
    return position;
  }

  /**
   * 规格别名（缺省空表）。
   * @param spec 规格。
   * @returns 逻辑 key → 可接受 id 列表。
   */
  private static aliasesOf(
    spec: DecompositionSpec,
  ): Readonly<Record<string, readonly string[]>> {
    return spec.aliases ?? {};
  }

  /**
   * 把逻辑 key 解析为计划里真实存在的步骤 id（先精确匹配，再按别名顺序取第一个存在者）。
   * @param key 逻辑 key 或真实 id。
   * @param position 计划 id → 位置。
   * @param aliases 别名表。
   * @returns 真实 id；不存在时为 undefined。
   */
  private static resolveId(
    key: string,
    position: ReadonlyMap<string, number>,
    aliases: Readonly<Record<string, readonly string[]>>,
  ): string | undefined {
    if (position.has(key)) return key;
    for (const candidate of aliases[key] ?? []) {
      if (position.has(candidate)) return candidate;
    }
    return undefined;
  }

  /**
   * 边去重键（`\u0000` 不会出现在 JSON 的普通 id 里，避免拼接歧义）。
   *
   * @param edge 依赖边。
   * @returns 去重键。
   */
  private static edgeKey(edge: DependencyEdge): string {
    return `${edge.from}\u0000${edge.to}`;
  }

  /**
   * 统一三位小数（消除浮点尾差，让回执可逐字节比较）。
   *
   * @param value 原始分数。
   * @returns 四舍五入到三位小数。
   */
  private static round3(value: number): number {
    return Math.round(value * 1_000) / 1_000;
  }

  /**
   * fail-closed 结果：零分 + 问题码（不臆造部分分数）。
   *
   * @param issues 校验问题。
   * @returns 全零评分结果。
   */
  private static rejected(issues: readonly DecompositionIssue[]): DecompositionScore {
    return {
      coverage: 0,
      redundancy: 0,
      orderViolations: 0,
      score: 0,
      details: {
        ok: false,
        issues,
        coveredKeys: [],
        missingKeys: [],
        excessStepIds: [],
        orderViolationEdges: [],
        unmetEdges: [],
      },
    };
  }
}
