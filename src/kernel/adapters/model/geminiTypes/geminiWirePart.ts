import type { GeminiFunctionCall } from "./geminiFunctionCall.ts";
import type { GeminiFunctionResponse } from "./geminiFunctionResponse.ts";
import type { GeminiInlineData } from "./geminiInlineData.ts";

/** Gemini wire 分片（请求与响应共用；未出现的字段即不发）。 */
export interface GeminiWirePart {
  /** 文本。 */
  readonly text?: string;
  /** 是否为思考文本（仅响应侧）。 */
  readonly thought?: boolean;
  /** 函数调用（model 内容）。 */
  readonly functionCall?: GeminiFunctionCall;
  /** 函数结果（user 内容）。 */
  readonly functionResponse?: GeminiFunctionResponse;
  /** 内联二进制（图像 / PDF）。 */
  readonly inlineData?: GeminiInlineData;
}
