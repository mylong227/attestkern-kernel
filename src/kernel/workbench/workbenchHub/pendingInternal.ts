import type { AskAnswer } from "../../../contracts/ports/runtime/userResponder/askAnswer.ts";
import type { AskQuestion } from "../../../contracts/ports/runtime/userResponder/askQuestion.ts";

export interface PendingInternal {
  readonly questions: readonly AskQuestion[];
  readonly askedAt: string;
  resolve: (answers: readonly AskAnswer[]) => void;
  reject: (error: Error) => void;
}
