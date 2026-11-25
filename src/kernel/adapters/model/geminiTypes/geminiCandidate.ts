import type { GeminiCandidateContent } from "./geminiCandidateContent.ts";

/** 单个候选回答。 */
export interface GeminiCandidate {
  /** 内容。 */
  readonly content?: GeminiCandidateContent;
  /** 结束原因。 */
  readonly finishReason?: string | null;
}
