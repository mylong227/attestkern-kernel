import type { ToolResultBudgetMeter } from '../../../foundation/toolResultBudgetMeter.ts';
import type { AgentCompactor } from '../agentCompactor.ts';

/** 模型计量与上下文投影共用同一压缩器、窗口和工具结果账本。 */
export interface StepBudgetDeps {
  /** 上下文压缩器（可选）：超预算时折叠较早历史。 */
  readonly compactor: ReturnType<typeof AgentCompactor.build> | undefined;
  /**
   * 工具结果预算计量器（M94，可选）：回合级累加器（spill + trim/snip 统一账目），
   * `AgentStepAssembler` 每回合新建、`StepRunner.budgetReadoutOfTurn` 收尾快照。
   * 缺省 undefined = 不计量（直接构造 StepRunner 的旧测试装配，零行为变更）。
   */
  readonly budgetMeter: ToolResultBudgetMeter | undefined;
  /**
   * 上下文窗口 token 数（可选，UI 容量面板的百分比分母）。
   *
   * 由组合根按 `ContextWindowCatalog`（env `ATTESTKERN_CONTEXT_WINDOW` → 厂商/模型表 → 缺省）
   * 解析后注入。缺省不传时快照仍产出（各类 token 数有效），仅「占窗口百分比」为未知。
   */
  readonly contextWindowTokens: number | undefined;
  /** 额外常驻系统片段（可选）。 */
  readonly fragments: readonly string[] | undefined;
}
