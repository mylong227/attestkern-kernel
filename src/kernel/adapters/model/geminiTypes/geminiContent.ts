import type { GeminiRole } from "../geminiTypes.ts";
import type { GeminiWirePart } from "./geminiWirePart.ts";

/** 单条 Gemini 消息内容。 */
export interface GeminiContent {
  /** 角色。 */
  readonly role: GeminiRole;
  /** 内容分片（相邻同角色消息会被合并到此数组）。 */
  readonly parts: GeminiWirePart[];
}
