import type { CompletionGate } from '../../../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { TodoPort } from '../../../../contracts/ports/runtime/todo/todoPort.ts';
import type { TurnDiffTrackerPort } from '../../../../contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { ReviewPort } from "../../../../contracts/ports/tool/review.ts";
import type { SessionRecorder } from "../../sessionRecorder.ts";
import { TurnFailureLedger } from "../../turnFailureLedger.ts";

/** 完成判定器装配项。 */
export interface TurnCompletionJudgeOptions {
  /** 会话记录器（回灌/纠偏事件出口）。 */
  readonly recorder: SessionRecorder;
  /** 完成闸门（可选）：模型声明完成时核验最近一次自验证。 */
  readonly completionGate?: CompletionGate | undefined;
  /** 回合级变更追踪器（可选）：判断本回合是否可能改过文件。 */
  readonly turnDiff?: TurnDiffTrackerPort | undefined;
  /** 独立审查端口（可选）。 */
  readonly reviewer?: ReviewPort | undefined;
  /** reviewer 的 blocker/major 是否阻断（默认 false = advisory）。 */
  readonly reviewBlock?: boolean | undefined;
  /** 待办端口（可选）：未完成时注入一次纠偏。 */
  readonly todo?: TodoPort | undefined;
  /** 生产装配传入本会话的验证失败记录。直接构造时缺省由当前判定器独享。 */
  readonly failureLedger?: TurnFailureLedger | undefined;
}
