import { ErrorMessage } from '../../util/errorMessage.ts';
import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/**
 * 模型流式帧的安全 JSON 解析（跨协议共享）。
 *
 * 为什么需要：SSE 帧是**不可信输入**（中间代理、被截断的连接、错误页都可能塞进非 JSON
 * 文本）。裸 `JSON.parse` 抛的是 `SyntaxError`——没有 status/retryable 分类，重试层
 * 无从判断，错误还会以「未分类异常」姿态穿透到回合外。本类把畸形帧收敛为
 * **不可重试的结构化 `ModelCallError`**（流已开始投递，重放会产生重复输出/二次副作用）。
 *
 * 2026-11-07 审计 P0：OpenAI 兼容 / Anthropic / llama.cpp 三条通路此前各写一份裸
 * `JSON.parse`；Gemini / Responses 已做对。此处收口为单一实现。
 */
export class SseFrames {
  private constructor() {}

  /**
   * 解析一帧 SSE data 负载。
   *
   * @param data 帧原始文本（`data:` 之后的部分）。
   * @param provider 协议/厂商名（错误归因，如 `Anthropic`）。
   * @returns 解析出的 JSON 值（调用方按协议形状收窄）。
   * @throws ModelCallError 帧不是合法 JSON（retryable=false：流已开始，重放会重复投递）。
   */
  public static parse(data: string, provider: string): unknown {
    try {
      return JSON.parse(data) as unknown;
    } catch (error) {
      const detail = ErrorMessage.of(error);
      throw new ModelCallError(KernelTexts.get('sseFrames.parse.error.1', { arg0: String(provider), arg1: String(detail) }), {
        retryable: false,
      });
    }
  }
}
