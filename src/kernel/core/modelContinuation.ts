import type { ModelMessage, ModelOutput } from '../../contracts/ports/model/model.ts';
import { TokenCount } from './turn/tokenCount.ts';

/** 截断续写只回传最新片段，会话结果则汇总所有片段的正文、推理和用量。 */
export class ModelContinuation {
  public static messageOf(fragment: ModelOutput): ModelMessage | undefined {
    const content = fragment.text ?? '';
    if (content.trim() === '' && fragment.toolCalls === undefined) return undefined;
    const { text, signature } = ModelContinuation.thinkingOf(fragment);
    return { role: 'assistant', content, reasoningContent: text, reasoningSignature: signature };
  }

  public static merge(previous: ModelOutput, next: ModelOutput): ModelOutput {
    const text = previous.text ? previous.text + (next.text ?? '') : next.text;
    const thinking = ModelContinuation.mergeThinking(
      ModelContinuation.thinkingOf(previous), ModelContinuation.thinkingOf(next),
    );
    // 半截工具调用和结束原因不累积，只使用最新响应的值。
    return {
      ...next,
      text,
      thinking,
      reasoning: thinking.text,
      reasoningSignature: thinking.signature,
      usage: TokenCount.mergeUsage(previous.usage, next.usage),
    };
  }

  private static thinkingOf(output: ModelOutput): NonNullable<ModelOutput['thinking']> {
    return {
      text: output.thinking?.text ?? output.reasoning,
      signature: output.thinking?.signature ?? output.reasoningSignature,
    };
  }

  /** 签名只对应原始段。拼接后的推理不携带任何单段签名。 */
  private static mergeThinking(
    previous: NonNullable<ModelOutput['thinking']>,
    next: NonNullable<ModelOutput['thinking']>,
  ): NonNullable<ModelOutput['thinking']> {
    if (next.signature || !previous.text) return next;
    if (!next.text) return previous;
    return { text: `${previous.text}\n${next.text}` };
  }
}
