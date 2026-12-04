import type { ModelUsage } from "../../../../contracts/ports/model/model.ts";
import type { ModelCallError } from '../../../../contracts/errors/modelCallError.ts';
import type { ToolStreamBlock } from "./toolStreamBlock.ts";

/** 流式累积状态：文本块 + 推理块 + 工具调用块（按槽位分桶）+ 末块 usage。 */
export interface StreamState {
  /** Terminal failure retained while reading remaining usage frames. */
  error?: ModelCallError;
  chunks: string[];
  reasoningChunks: string[];
  toolBlocks: (ToolStreamBlock | undefined)[];
  usage: ModelUsage | undefined;
  finishReason: string | undefined;
  /** 是否收到过 `[DONE]` 终止标记（EOF 完整性判定用）。 */
  sawDone: boolean;
}
