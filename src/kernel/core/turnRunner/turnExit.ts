import type { PendingRequest } from '../../../contracts/ports/runtime/agent/pendingRequest.ts';
import type { TurnStopReason } from './turnOutcome.ts';

/** 只有审批挂起携带待处理请求，不能落入普通的兜底总结路径。 */
export type TurnExit =
  | { readonly reason: Exclude<(typeof TurnStopReason)[keyof typeof TurnStopReason], typeof TurnStopReason.approvalSuspended> }
  | { readonly reason: typeof TurnStopReason.approvalSuspended; readonly pendingRequests: readonly PendingRequest[] };
