import type { GraphNodeStatus } from "../../../contracts/ports/autonomy/graphNodeStatus.ts";

/** 节点状态变更（与 `WorkflowRunner` 的 `GraphNodeUpdate` 结构相同，避免反向 import）。 */
export interface WorkflowNodeUpdate {
  readonly id: string;
  readonly status: GraphNodeStatus;
  readonly error?: string;
  readonly steps?: number;
  readonly durationMs?: number;
}
