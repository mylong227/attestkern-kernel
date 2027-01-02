import type { ModelUsage } from "../../../../contracts/ports/model/model.ts";
import type { ToolCallIdAllocator } from "../toolCallIdAllocator.ts";
import type { GeminiStreamCall } from "./geminiStreamCall.ts";

/** 流式累积状态。 */
export interface GeminiStreamState {
  /** 文本增量。 */
  textChunks: string[];
  /** 思考增量（不进入正文、不推 onText）。 */
  reasoningChunks: string[];
  /** 工具调用（按 id 去重合并）。 */
  calls: GeminiStreamCall[];
  /** 缺 id 时的合成 id 分配器（M51 单一真源，实例级单调）。 */
  toolIds: ToolCallIdAllocator;
  /** 末帧用量（覆盖写）。 */
  usage?: ModelUsage | undefined;
  /** 结束原因（取最后一个非空值）。 */
  finishReason?: string | undefined;
  /** 已见到 `[DONE]`：之后的帧一律忽略（EX-01 迟到分片）。 */
  closed: boolean;
}
