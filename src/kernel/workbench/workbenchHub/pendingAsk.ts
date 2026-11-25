import type { AskQuestion } from "../../../contracts/ports/runtime/userResponder/askQuestion.ts";

/** 挂起中的提问（UI 呈现「等待用户输入」状态的依据）。 */
export interface PendingAsk {
  readonly sessionId: string;
  readonly questions: readonly AskQuestion[];
  readonly askedAt: string;
}
