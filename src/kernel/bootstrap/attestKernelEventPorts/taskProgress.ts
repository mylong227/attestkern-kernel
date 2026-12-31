import type { EventPort } from '../../../contracts/ports/runtime/eventPort.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolInputSink } from '../../../contracts/ports/tool/toolInputSink.ts';
import { SecretRedactor } from '../../../foundation/secretRedactor.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { log } from '../../util/logger.ts';
import type { AttestTaskOptions } from '../attestKernelTypes/attestTaskOptions.ts';

/** 只投递进度和正文，工具参数、推理、回执与恢复令牌不进入通知。 */
export class TaskProgress implements EventPort, ToolInputSink {
  public readonly name = 'task-progress';
  private readonly fragments = new Map<string, string | null>();
  private pending = 0;
  private static readonly MAX_PENDING = 128;
  private static readonly MAX_LINE = 16_384;

  public constructor(private readonly notify: NonNullable<AttestTaskOptions['onEvent']>) {}

  public emit(event: SessionEvent): void {
    const { type, seq, sessionId } = event;
    if (type === 'assistant') this.finishLine(sessionId);
    if (type === 'user') this.fragments.delete(sessionId);
    const content = type === 'assistant' && Shape.isObject(event.payload) ? event.payload['content'] : undefined;
    this.send({
      type, sessionId, ...(seq !== undefined && { seq }),
      ...(typeof content === 'string' && { text: SecretRedactor.redactText(content) }),
    });
  }

  public onToolInput(): void {
    // 不向应用转发尚未校验的工具参数。
  }

  public onStreamReset(sessionId: string): void {
    this.fragments.delete(sessionId);
    this.send({ type: 'stream_reset', sessionId });
  }

  /** 以完整行作为打码边界，避免把跨分片的密钥拆开后分别放行。超长行整体隐藏。 */
  public onTextDelta(text: string, sessionId?: string): void {
    if (!sessionId || !text) return;
    if (!this.fragments.has(sessionId) && this.fragments.size >= TaskProgress.MAX_PENDING) return;
    let start = 0;
    while (start < text.length) {
      const newline = text.indexOf('\n', start);
      const end = newline < 0 ? text.length : newline + 1;
      const prefix = this.fragments.get(sessionId);
      const length = (prefix?.length ?? 0) + end - start;
      this.fragments.set(sessionId, prefix === null || length > TaskProgress.MAX_LINE
        ? null : (prefix ?? '') + text.slice(start, end));
      if (newline >= 0) this.finishLine(sessionId);
      start = end;
    }
  }

  private finishLine(sessionId: string): void {
    const text = this.fragments.get(sessionId);
    this.fragments.delete(sessionId);
    if (text !== undefined) this.send({
      type: 'text_delta', sessionId, text: text === null ? SecretRedactor.MASK : SecretRedactor.redactText(text),
    });
  }

  /** 按接收顺序调用。用户异步通知不阻塞模型、审批或强制审计。 */
  private send(event: Parameters<NonNullable<AttestTaskOptions['onEvent']>>[0]): void {
    if (this.pending >= TaskProgress.MAX_PENDING) {
      log.warn('sdk.event.dropped', { type: event.type });
      return;
    }
    const failed = (): void => { log.warn('sdk.event.failed', { type: event.type }); };
    try {
      const notify = this.notify;
      const result: unknown = notify(Object.freeze(event));
      if (result && typeof result === 'object' && 'then' in result) {
        this.pending++;
        void Promise.resolve(result).catch(failed).finally(() => { this.pending--; });
      }
    } catch {
      failed();
    }
  }
}
