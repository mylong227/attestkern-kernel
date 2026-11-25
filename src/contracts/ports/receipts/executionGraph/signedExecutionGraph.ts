import type { ReceiptSignature } from "../actionReceipt.ts";
import type { ExecutionGraph } from "../executionGraph.ts";

/** 已签名执行图（对 `JCS(graph)` 签名）。 */
export interface SignedExecutionGraph {
  readonly graph: ExecutionGraph;
  readonly signature: ReceiptSignature;
}
