import type { GraphNodeStatus } from "../../../contracts/ports/autonomy/graphNodeStatus.ts";

/**
 * @beta
 * 节点状态变更事件。
 */
export interface GraphNodeUpdate {
  /** 步骤 ID。 */
  readonly id: string;
  /** 新状态。 */
  readonly status: GraphNodeStatus;
  /** 失败/跳过原因。 */
  readonly error?: string;
  /** 子智能体步数（done 时有效）。 */
  readonly steps?: number;
  /** 耗时（毫秒）。 */
  readonly durationMs?: number;
}
