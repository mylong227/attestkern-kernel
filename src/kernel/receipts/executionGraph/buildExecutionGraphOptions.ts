import type { ExecutionGraphEdge } from "../../../contracts/ports/receipts/executionGraph.ts";
import type { ExecutionGraphRun } from "./executionGraphRun.ts";

/** 构建选项。 */
export interface BuildExecutionGraphOptions {
  readonly runs: readonly ExecutionGraphRun[];
  readonly edges: readonly ExecutionGraphEdge[];
  readonly issuedAt?: string | undefined;
}
