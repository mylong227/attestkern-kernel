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
import { Shape } from '../util/shapeGuard.ts';

/** 计划中的一步（`id` 是规格 key 的唯一匹配锚点）。 */
export interface DecompositionStep {
  /** 步骤 id（规格 `requiredKeys` 按此精确匹配）。 */
  readonly id: string;
  /** 人读标题（不参与评分，便于夹具/回执阅读）。 */
  readonly title: string;
  /** 本步声明的前置依赖 id（可不写；写了就必须能在计划内解析）。 */
  readonly dependsOn?: readonly string[] | undefined;
}

/** 待评分的计划。 */
export interface DecompositionPlan {
  /** 步骤序列（数组顺序即执行顺序）。 */
  readonly steps: readonly DecompositionStep[];
}

/** 依赖边：`to` 依赖 `from`，因此 `from` 必须排在 `to` 之前。 */
export interface DependencyEdge {
  /** 前置步骤 id。 */
  readonly from: string;
  /** 后继步骤 id。 */
  readonly to: string;
}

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

/** 机读问题码：结构不合法、语义不合法（均 fail-closed）。 */
export type DecompositionIssueCode =
  | 'PLAN_SHAPE_INVALID'
  | 'SPEC_SHAPE_INVALID'
  | 'SPEC_MAX_STEPS_INVALID'
  | 'SPEC_REQUIRED_KEYS_EMPTY'
  | 'DUPLICATE_REQUIRED_KEY'
  | 'DUPLICATE_STEP_ID'
  | 'UNKNOWN_DEPENDENCY'
  | 'SELF_DEPENDENCY';

/** 单条问题（码 + 可定位的 id，不拼自然语言文案）。 */
export interface DecompositionIssue {
  /** 机读问题码。 */
  readonly code: DecompositionIssueCode;
  /** 问题主体（步骤 id 或 required key）。 */
  readonly stepId?: string | undefined;
  /** 相关依赖 id（未知/自依赖时填）。 */
  readonly dependencyId?: string | undefined;
}

/** 明细：覆盖/冗余/依赖问题的逐条证据。 */
export interface DecompositionDetails {
  /** 输入是否通过 fail-closed 校验（false 时其余明细为空、score 为 0）。 */
  readonly ok: boolean;
  /** 校验问题（ok 为 true 时为空数组）。 */
  readonly issues: readonly DecompositionIssue[];
  /** 已覆盖的 required key。 */
  readonly coveredKeys: readonly string[];
  /** 未覆盖的 required key。 */
  readonly missingKeys: readonly string[];
  /** 超出 `maxSteps` 的步骤 id（按计划顺序）。 */
  readonly excessStepIds: readonly string[];
  /** 依赖倒置的边（两端都存在，但顺序反了）。 */
  readonly orderViolationEdges: readonly DependencyEdge[];
  /** 依赖端点缺失的边（计划里找不到 `from` 或 `to`）。 */
  readonly unmetEdges: readonly DependencyEdge[];
}

/** 评分结果（`score` 为 0–1，三处全满足时为 1）。 */
export interface DecompositionScore {
  /** required key 覆盖率。 */
  readonly coverage: number;
  /** 超量步骤占比（0 = 未超量）。 */
  readonly redundancy: number;
  /** 依赖契约违规总数（倒置 + 未满足）。 */
  readonly orderViolations: number;
  /**
   * 加权总分：`coverage * 0.6 + redundancyScore * 0.2 + orderScore * 0.2`。
   *
   * 其中 `redundancyScore = max(0, 1 - 超量步数 * 0.5)`、`orderScore` 为 0/1 二元判据，
   * 结果保留三位小数；三处全满足时恒为 1。
   */
  readonly score: number;
  /** 逐条证据。 */
  readonly details: DecompositionDetails;
}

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

  /** 纯静态类：禁止实例化。 */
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
