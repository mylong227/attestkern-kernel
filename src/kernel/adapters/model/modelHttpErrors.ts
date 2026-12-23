import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import type { ModelRequest, ModelUsage } from '../../../contracts/ports/model/model.ts';
import { log } from '../../util/api/logging.ts';
import { ModelResponseShape } from './modelResponseShape.ts';

/**
 * 非流式/流式 HTTP 错误 → 结构化 `ModelCallError` 的共享映射器（2026-10-03 修，审计 D1/D3）。
 *
 * 为什么必须有它：`RetryingModel.isRetryable` 的分类依据是错误的 `status` / `retryable` /
 * `retryAfterMs` 结构化字段；此前 Anthropic / Responses 适配器抛的是裸 `Error`（消息里虽然
 * 带着 `HTTP 429`，但不参与判定）⇒ 429 限流、529 过载、5xx 瞬态故障**一次都不重试**直接炸掉
 * 整个回合，而熔断器照常计数——重试层缺席、熔断层在场，组合行为完全错位。
 * OpenAI 兼容适配器已有等价实现（`httpError`），本类把它抽成跨协议共享，新协议接入即得正确分类。
 */
export class ModelHttpErrors {
  /**
   * `Retry-After` 的等待上限（5 分钟，2026-11-07 审计 P1-38）。
   *
   * 此前两处实现语义漂移：OpenAI 兼容路径封顶 60s，共享映射器不封顶——上游给一个
   * 荒谬值（如 `Retry-After: 86400`）会让重试层睡一整天。现统一封顶，且**只有这一份实现**。
   */
  public static readonly MAX_RETRY_AFTER_MS = 300_000;

  /**
   * HTTP 状态码是否可重试（与 `RetryingModel.isRetryable` 的状态码口径一致）。
   * @param status HTTP 状态码。
   * @returns 429/408/409/5xx 时 true。
   */
  public static retryableOf(status: number): boolean {
    return status === 429 || status === 408 || status === 409 || (status >= 500 && status <= 599);
  }

  /**
   * 解析 `Retry-After` 头（秒数或 HTTP 日期两种形态）为毫秒。
   * @param header Retry-After 头原值。
   * @returns 建议等待毫秒数（0..MAX_RETRY_AFTER_MS）；无法解析时 undefined。
   */
  public static parseRetryAfter(header: string): number | undefined {
    const seconds = Number(header.trim());
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(ModelHttpErrors.MAX_RETRY_AFTER_MS, Math.round(seconds * 1000));
    }
    const at = Date.parse(header);
    if (!Number.isNaN(at)) {
      return Math.min(ModelHttpErrors.MAX_RETRY_AFTER_MS, Math.max(0, at - Date.now()));
    }
    return undefined;
  }

  /**
   * 把非 2xx 响应转为结构化错误（消费响应体以便连接复用，并把 body 摘要落日志）。
   *
   * **2026-11-08 审计 P1-2**：OpenAI 兼容适配器此前自带一份 `httpError`，虽然也 dump 了响应体，
   * 却**没有把 body 放进 `ModelCallError.responseBody`** —— 而 `StepRunner.isPromptTooLong`
   * 正是读该字段判断「上下文超窗」并触发强制压缩。默认适配器上该判据永远读不到端点原因，
   * 上下文溢出恢复形同虚设。现统一由本方法承载（含 OpenAI 的 400 请求 dump），
   * 且**任何协议都必带 `responseBody`**。
   *
   * @param response fetch 返回的非 2xx 响应。
   * @param label 错误消息前缀（区分生成/流式与协议）。
   * @param request 原始请求（可选）：仅 400 时 dump messages 关键字段辅助定位，不给则不 dump。
   * @returns 携带 status / retryable / retryAfterMs / responseBody 的结构化模型调用错误
   *          （不抛出，由调用方决定）。
   */
  public static async from(
    response: Response,
    label: string,
    request?: ModelRequest,
  ): Promise<ModelCallError> {
    const status = response.status;
    const retryAfter = response.headers.get('retry-after');
    const retryAfterMs =
      retryAfter === null ? undefined : ModelHttpErrors.parseRetryAfter(retryAfter);
    // 非 2xx 时消费掉响应体：既留下可定位的真实原因，也避免连接因 body 未读而无法复用。
    // R4/p21-4：**有界**读取（64 KiB 即停并取消流）。旧实现 `response.text()` 无界整读——
    // 坏掉/被劫持/写错的重定向端点返回 500 + 数 GB body（或正文持续推送）时进程先 OOM，
    // 根本得不到「请求失败」这个结论。
    const bodyText = await ModelResponseShape.drainBounded(response);
    const dump: Record<string, unknown> = {
      status,
      label,
      body: bodyText.slice(0, ModelResponseShape.MAX_BODY_CHARS),
    };
    // #OBS-6：400 时把请求 messages 的 assistant 段落关键字段一并 dump（含 reasoning_content 是否缺失），
    // 方便定位「deepseek 思考模式 must be passed back」类问题的实际断点。
    if (request !== undefined && status === 400) {
      dump['reqMessages'] = ModelHttpErrors.requestDump(request);
    }
    log.error('model.http.error', dump);
    return new ModelCallError(`${label}: HTTP ${status}`, {
      status,
      retryable: ModelHttpErrors.retryableOf(status),
      retryAfterMs,
      responseBody: bodyText.slice(0, ModelResponseShape.MAX_BODY_CHARS),
    });
  }

  /**
   * 请求消息摘要（400 定位用）：只取角色、正文长度/开头、推理字段是否存在、工具调用数。
   *
   * 从 `OpenAiCompatibleModel.httpError` 原样迁入（2026-11-08 审计 P1-2）：该 dump 对定位
   * 「reasoning_content 缺失导致 400」有实际价值，收口时不得丢失。
   * @param request 原始模型请求。
   * @returns 每条消息一行的摘要数组（不含敏感正文全文）。
   */
  public static requestDump(request: ModelRequest): readonly Record<string, unknown>[] {
    return request.messages.map((message, index) => {
      const wire = Object.fromEntries(Object.entries(message)) as Record<string, unknown>;
      return {
        i: index,
        role: wire['role'],
        hasContent:
          typeof wire['content'] === 'string'
            ? (wire['content'] as string).slice(0, 80)
            : wire['content'],
        hasReasoning:
          typeof wire['reasoningContent'] === 'string'
            ? `len=${String((wire['reasoningContent'] as string).length)}`
            : 'NO',
        toolCalls: Array.isArray(wire['toolCalls']) ? (wire['toolCalls'] as unknown[]).length : 0,
        toolCallId: wire['toolCallId'],
      };
    });
  }

  /**
   * 把流中 `error` 事件负载转为结构化错误（审计 D3：流中错误此前被静默丢弃，
   * 半截文本/半截工具参数会被当成成功输出）。
   * @param provider 协议/厂商名（错误消息归因）。
   * @param errorType 上游错误类型（如 Anthropic 的 `overloaded_error`）。
   * @param message 上游错误消息。
   * @returns 按类型映射伪状态码的结构化错误（overloaded→529、rate limit→429、timeout→504）。
   */
  public static streamError(provider: string, errorType: string, message: string, usage?: ModelUsage): ModelCallError {
    const kind = `${errorType} ${message}`;
    const status = /invalid[_ -]?(?:request|argument|params)|request is invalid/i.test(kind) ? 400
      : /authentication|unauthorized|invalid[_ -]?(?:api[_ -]?key|token)/i.test(kind) ? 401
      : /permission|forbidden|access[_ -]?denied/i.test(errorType) ? 403
      : /insufficient[_ -]?quota|quota[_ -]?exceeded/i.test(kind) ? 402
      : /overloaded/i.test(errorType)
      ? 529
      : /rate.?limit/i.test(errorType)
        ? 429
        : /timeout/i.test(errorType)
          ? 504
          : 500;
    return new ModelCallError(
      `${String(provider)} 流中错误: ${String(errorType)}${String(message === '' ? '' : `: ${message}`)}`,
      {
        status,
        retryable: ModelHttpErrors.retryableOf(status),
        usage,
      },
    );
  }
}
