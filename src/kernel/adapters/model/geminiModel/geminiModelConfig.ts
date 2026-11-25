
/** Gemini 模型配置。 */
export interface GeminiModelConfig {
  /** API Key；缺省时依次读 `GEMINI_API_KEY` / `GOOGLE_API_KEY`，仍缺即 fail-closed。 */
  readonly apiKey?: string | undefined;
  /** API 基址（缺省 `https://generativelanguage.googleapis.com/v1beta`；未带版本段时自动补）。 */
  readonly baseUrl?: string | undefined;
  /** 模型标识（如 `gemini-2.5-flash`；也可写资源名 `models/gemini-2.5-flash`）。 */
  readonly model: string;
  /** 单次请求的**空闲**超时（毫秒）；`<=0` 关闭空闲超时（仍支持调用方取消）。 */
  readonly timeoutMs?: number | undefined;
  /** `timeoutMs` 的兼容别名（与其余适配器的 `requestTimeoutMs` 同名，二者取其一）。 */
  readonly requestTimeoutMs?: number | undefined;
  /** 请求未显式给 `maxOutputTokens` 时使用的默认输出上限。 */
  readonly maxOutputTokens?: number | undefined;
  /** 请求未显式给 `reasoningEffort` 时使用的默认推理档位。 */
  readonly reasoningEffort?: string | undefined;
}
