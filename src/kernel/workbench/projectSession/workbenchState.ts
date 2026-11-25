import type { PendingAsk } from "../workbenchHub.ts";
import type { WorkbenchMessage } from "./workbenchMessage.ts";

/** 投影后的会话状态（UI 的一次 render 输入）。 */
export interface WorkbenchState {
  readonly sessionId: string;
  readonly startedAt?: string | undefined;
  readonly lastSeq?: number | undefined;
  readonly messages: readonly WorkbenchMessage[];
  readonly todos: readonly { content: string; status: string }[];
  readonly plan: unknown;
  /** 模型用量事件的原始 payload（{usage, modelName?…}），聚合口径由 UI 决定。 */
  readonly usage: readonly unknown[];
  readonly turnDiffs: readonly string[];
  readonly pendingAsk?: PendingAsk | undefined;
}
