import type { GeminiWirePart } from "./geminiWirePart.ts";

/** 候选回答的内容。 */
export interface GeminiCandidateContent {
  /** 内容分片。 */
  readonly parts?: readonly GeminiWirePart[];
}
