import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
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
    private readonly recorder: ActionReceiptRecorder,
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
      log.warn('embed.receipts.observe_failed', {
        error: AttestKernelSupport.messageOf(error),
      });
    }
    this.inner.emit(event);
  }

  public replay(event: SessionEvent): void {
    (this.inner.replay ?? this.inner.emit).call(this.inner, event);
  }

  /**
   * 先等回执队列落链，再 flush 内层端口。
   * @returns 无返回值。
   */
  public async flush(): Promise<void> {
    await this.recorder.flush();
    await this.inner.flush?.();
  }
}
