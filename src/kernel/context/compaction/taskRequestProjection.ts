import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { ModelMessage } from '../../../contracts/ports/model/model.ts';
import type { RequestOverhead } from '../../../contracts/ports/context/contextCompactor/requestOverhead.ts';
import type { TokenEstimator } from '../../../foundation/tokenEstimator.ts';
import { CompactionBoundaries } from './contextCompactor/compactionBoundaries.ts';
import { CompactionComposer } from './compactionComposer.ts';

/** 每次从原始事件投影恢复用户文本。摘要、附件说明、工具回显都没有授权语义。 */
export class TaskRequestProjection {
  public constructor(
    private readonly estimator: TokenEstimator,
    private readonly windowTokens: number | undefined,
    private readonly isRequest: (message: ModelMessage) => boolean,
  ) {}

  /** 压缩只丢弃前部整轮。按保留的后缀对齐，用户文本不经裁剪，附件仍按原图像预算处理。 */
  public restore(source: readonly ModelMessage[], output: readonly ModelMessage[], summary?: string): ModelMessage[] {
    const users = source.filter(message => message.role === 'user');
    const retained = output.reduce((count, message) => count + Number(message.role === 'user'), 0);
    let cursor = users.length - retained;
    if (cursor < 0) throw new AttestError(ErrorCode.CONFLICT, '压缩后用户消息来源不明');
    const omitted = users.slice(0, cursor).filter(this.isRequest)
      .map(({ content }): ModelMessage => ({ role: 'user', content }));
    const prefix = CompactionComposer.leadingSystemMessages(source);
    const projected = output.map((message, index): ModelMessage => {
      if (index === prefix.length && message.role === 'system' && message.content === summary) {
        // 重建摘要含用户、助手和工具的历史片段，不能以系统指令的权限重新注入。
        return { role: 'assistant', content: message.content };
      }
      if (message.role !== 'user') return message;
      const original = users[cursor++]!;
      return this.isRequest(original) && message.content !== original.content
        ? { ...message, content: original.content } : message;
    });
    return [...projected.slice(0, prefix.length), ...omitted, ...projected.slice(prefix.length)];
  }

  /** 压缩阈值是触发点。真实窗口还须容纳本轮工具、动态提示与保留的工具对。 */
  public fit(messages: ModelMessage[], overhead: RequestOverhead | undefined, summary?: string): ModelMessage[] {
    const limit = Math.min(this.windowTokens ?? Infinity, overhead?.maxTokens ?? Infinity);
    if (!Number.isFinite(limit)) return messages;
    const fixed = CompactionBoundaries.imageTokensOf(messages) + (overhead?.tools ?? []).reduce(
      (total, tool) => total + this.estimator.estimate(JSON.stringify(tool)), 0);
    if (this.estimator.estimateMessages(messages) + fixed <= limit) return messages;
    const index = summary === undefined ? -1 : messages.findIndex(message =>
      message.role === 'assistant' && message.content === summary && !message.toolCalls);
    const required = index < 0 ? messages : messages.filter((_, position) => position !== index);
    const minimum = this.estimator.estimateMessages(required) + fixed;
    if (minimum <= limit) return required;
    throw new AttestError(ErrorCode.BUDGET_EXCEEDED,
      `上下文至少需要 ${String(minimum)} token，当前窗口 ${String(limit)}，请缩减输入或使用更大窗口`);
  }
}
