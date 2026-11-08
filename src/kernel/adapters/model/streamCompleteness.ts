import { ModelCallError } from '../../../contracts/errors/modelCallError.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** 流结束时可用的完成信号（不同协议用不同字段表达）。 */
export interface StreamCompletionSignals {
  /** 是否见到协议级终止标记（OpenAI `[DONE]` / Anthropic `message_stop` / Ollama `done:true`）。 */
  readonly terminal: boolean;
  /** 规范化后的结束原因（`finish_reason` / `stop_reason` / `finishReason`）。 */
  readonly finishReason?: string | undefined;
}

/**
 * 流式响应完成性判定（跨协议共享的 fail-closed 收口）。
 *
 * 为什么必须收口：EOF 不等于「正常完成」。连接被中途切断时，半截文本看似正常，
 * 而**半截工具参数会被当成合法 JSON 执行**（OpenAI 通路已因此显式抛错，注释即教训）。
 * 判据：见到协议级终止标记**或**拿到结束原因，二者至少一个；否则整条流判失败。
 *
 * 不可重试：增量已投递给 live sink，重试会出现「前缀 + 全文」重复；若工具已部分执行，
 * 重试还会二次副作用。让回合显式失败，由用户决定是否重跑。
 *
 * 2026-11-07 审计 P0：此前只有 OpenAI 兼容通路做这项检查，Anthropic / Ollama /
 * Responses / Gemini 四条通路在断流后照常返回累积结果。
 */
export class StreamCompleteness {
  private constructor() {}

  /**
   * 断言流已正常结束。
   *
   * @param signals 终止标记与结束原因。
   * @param provider 协议/厂商名（错误归因）。
   * @returns 无返回值（正常结束时静默通过）。
   * @throws ModelCallError 既无终止标记也无结束原因（retryable=false）。
   */
  public static assertComplete(signals: StreamCompletionSignals, provider: string): void {
    if (signals.terminal || signals.finishReason !== undefined) {
      return;
    }
    throw new ModelCallError(
      KernelTexts.get('streamCompleteness.assertComplete.error.1', { arg0: String(provider) }),
      { retryable: false },
    );
  }
}
