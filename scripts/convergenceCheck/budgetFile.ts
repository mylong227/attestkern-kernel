import type { BudgetEntry } from "./budgetEntry.ts";

/** 预算文件形状（`defaults/convergence-budget.json`）。 */
export interface BudgetFile {
  readonly version: number;
  readonly updatedAt: string;
  readonly metrics: Readonly<Record<string, BudgetEntry>>;
}
