import type { ToolResultBudgetReadout } from "../toolResultBudgetReadout.ts";
import type { ToolResultBudgetReadoutTotals } from "./toolResultBudgetReadoutTotals.ts";

/** 工具结果预算读数存放端口（内核级单槽最新值 + 累计面；`AgentTurnFinalizer` 写、`KernelSentinel` 读）。 */
export interface ToolResultBudgetReadoutStore {
  /** 记录一次读数（覆盖式：只保留最新；累计面只累计带观测值的读数）。 */
  record(readout: ToolResultBudgetReadout): void;
  /** 最近一次读数；从未记录为 undefined。 */
  latest(): ToolResultBudgetReadout | undefined;
  /** 累计面（Σ 口径）。从未记录带观测值的读数为 undefined。 */
  totals(): ToolResultBudgetReadoutTotals | undefined;
}
