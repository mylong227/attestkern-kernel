/**
 * Responses API 的 wire 类型（只描述本适配器实际读写的字段）。
 *
 * 单独成文件而不是塞在 `responsesModel.ts`：主适配器已贴近仓库「上帝类」门禁
 * （方法数 / 类行数），而协议形状与请求/响应编排是两件事，拆开后两边都更容易审阅
 * （纯类型，不新增任何运行时逻辑）。同源先例：`geminiTypes.ts`。
 */

/** wire 层响应。 */
export interface ResponsesResponse {
  readonly id: string;
  /** 响应状态（`completed` / `incomplete` / `failed`；LR-01）。 */
  readonly status?: string;
  /** 未完成原因（`max_output_tokens` 表示输出被截断；LR-01）。 */
  readonly incomplete_details?: { readonly reason?: string } | null;
  readonly output?: readonly ResponsesOutputItem[];
  /** token 用量（#S29）。 */
  readonly usage?: {
    readonly input_tokens: number;
    readonly output_tokens: number;
    readonly total_tokens: number;
    readonly input_tokens_details?: { readonly cached_tokens?: number };
  };
}

/** wire 层输出项：reasoning / message / function_call。 */
export interface ResponsesOutputItem {
  readonly type: string;
  readonly call_id?: string;
  readonly name?: string;
  readonly arguments?: string;
  readonly summary?: readonly { readonly text: string }[];
  readonly content?: readonly { readonly text: string }[];
}
