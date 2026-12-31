import { TeeEventPort } from './teeEventPort.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { RequiredObserverError } from "../../../contracts/errors/requiredObserverError.ts";
import type { EventPort } from "../../../contracts/ports/runtime/eventPort.ts";
import { log } from "../../util/logger.ts";
import { AttestKernelSupport } from "../attestKernelSupport.ts";
import type { ActionReceiptRecorder } from "./actionReceiptRecorder.ts";

export class ReceiptObservingEventPort implements EventPort {
  public readonly name: string;

  /**
   * @param inner 被装饰的事件端口。
   * @param recorder 回执观察者。
   */
  public constructor(
    private readonly inner: EventPort,
    private readonly recorder: Pick<ActionReceiptRecorder, 'observe' | 'flush'>,
  ) {
    this.name = `receipts:${inner.name}`;
  }

  /**
   * 观察后转发事件。
   * @param event 会话事件。
   * @returns 无返回值。
   */
  public emit(event: SessionEvent): void {
    try {
      this.recorder.observe(event);
    } catch (error) {
      if (event.type === 'tool_call' || event.type === 'tool_result') throw new RequiredObserverError('observe', error);
      log.warn('embed.receipts.observe_failed', {
        error: AttestKernelSupport.messageOf(error),
      });
    }
    this.inner.emit(event);
  }

  public replay(event: SessionEvent): void {
    (this.inner.replay ?? this.inner.emit).call(this.inner, event);
  }

  public historyChanged(sessionId: string): void {
    this.inner.historyChanged?.(sessionId);
  }

  /**
   * 先等回执队列落链，再 flush 内层端口。
   * @returns 无返回值。
   */
  public async flush(checked = false): Promise<void> {
    try {
      await this.recorder.flush();
    } catch (error) {
      throw new RequiredObserverError('flush', error);
    }
    if (this.inner instanceof TeeEventPort) await this.inner.flush(checked);
    else await this.inner.flush?.();
  }
}
