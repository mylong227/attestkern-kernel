
/**
 * @beta
 * 本地模型原生适配器（B5）：对接 Ollama / llama.cpp 原生协议。
 *
 * 端点：`<baseUrl>/api/chat`（Ollama 原生 chat 协议，也是本地模型最成熟、且原生支持
 * 工具调用与流式（NDJSON）的端口）。llama.cpp 的 `server` 同时提供 OpenAI 兼容的
 * `/v1`，那类端点直接走 `openai` 适配器 + `--base-url` 即可；本适配器补齐「原生」缺口。
 *
 * 默认 baseUrl = http://localhost:11434（Ollama 默认端口），无需外网、零密钥即可跑。
 *
 * **命名说明（2026-11-07 审计 P3）**：类名与适配器 id `llamacpp` 是历史命名，保留它是为了
 * `attestkern.json` / CLI 的配置兼容；本适配器说的是 **Ollama `/api/chat`**，不是 llama.cpp
 * 的 `/completion`。llama.cpp server 的 OpenAI 兼容 `/v1` 端点请用 `openai` 适配器 + baseUrl。
 */
export interface LlamaCppConfig {
  /** 本地服务基址，如 http://localhost:11434。 */
  readonly baseUrl: string;
  /** 模型名，如 llama3 / qwen2.5。 */
  readonly model: string;
  /** 可选鉴权（vLLM 等需 Bearer）。Ollama 通常留空。 */
  readonly apiKey?: string | undefined;
  /**
   * 单次请求的**空闲**超时（毫秒，可选）：连续静默超过该值即中止并抛可重试错误。
   * 优先级 本字段 > 环境变量 `ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS` > 库级默认；`<=0` 关闭空闲超时。
   */
  readonly requestTimeoutMs?: number | undefined;
}
