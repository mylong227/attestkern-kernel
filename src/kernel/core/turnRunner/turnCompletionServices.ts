import type { CompletionGate } from '../../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { TodoPort } from '../../../contracts/ports/runtime/todo/todoPort.ts';
import type { ReviewPort } from "../../../contracts/ports/tool/review.ts";
import type { TurnFailureLedger } from "../turnFailureLedger.ts";

/** 完成判定相关端口（闸门 / 审查 / 待办 / 失败台账）。 */
export interface TurnCompletionServices {
  /** 回合完成闸门（A1，可选）：模型声明完成时核验最近一次自验证（每回合至多一次）。 */
  readonly gate?: CompletionGate | undefined;
  /** 独立审查端口（VER-06，可选）：完成声明时跑一次干净上下文审查。 */
  readonly reviewer?: ReviewPort | undefined;
  /** 是否把 reviewer 的 blocker/major 当阻断（默认 false = advisory）。 */
  readonly reviewBlock?: boolean | undefined;
  /** 待办端口（可选）：宣告完成时仍有 pending/in_progress 则注入一次纠偏。 */
  readonly todo?: TodoPort | undefined;
  /** 验证失败签名台账（U2-2 VRR-Stop）：缺省取跨回合共享单例。 */
  readonly failureLedger?: TurnFailureLedger | undefined;
}
