import { RequiredObserverError } from '../../../contracts/errors/requiredObserverError.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { EventPort } from "../../../contracts/ports/runtime/eventPort.ts";
import { log } from "../../util/logger.ts";
import { AttestKernelSupport } from "../attestKernelSupport.ts";

/** 事件端口扇出：按注册顺序转发，单个端口异常不影响其余端口。 */
export class TeeEventPort implements EventPort {
  public readonly name = 'tee';

  /**
   * @param ports 下游事件端口（按注册顺序转发）。
   */
  public constructor(private readonly ports: readonly EventPort[]) {}

  public historyChanged(sessionId: string): void {
    for (const port of this.ports) {
      try {
        port.historyChanged?.(sessionId);
      } catch (error) {
        if (error instanceof RequiredObserverError) throw error;
        log.warn('embed.events.history_failed', { port: port.name });
      }
    }
  }

  /**
   * 逐端口转发；单端口异常只告警。
   * @param event 会话事件。
   * @returns 无返回值。
   */
  public emit(event: SessionEvent): void {
    for (const port of this.ports) {
      try {
        port.emit(event);
      } catch (error) {
        log.warn('embed.events.emit_failed', {
          port: port.name,
          error: AttestKernelSupport.messageOf(error),
        });
      }
    }
  }

  /**
   * 逐端口刷新。关闭时收集所有失败，常规刷新保留可选端口的告警语义。
   * @returns 无返回值。
   */
  public async flush(checked = false): Promise<void> {
    const failures: unknown[] = [];
    for (const port of this.ports) {
      try {
        if (port instanceof TeeEventPort) await port.flush(checked);
        else await port.flush?.();
      } catch (error) {
        if (checked || error instanceof RequiredObserverError) failures.push(error);
        log.warn('embed.events.flush_failed', {
          port: port.name,
          error: AttestKernelSupport.messageOf(error),
        });
      }
    }
    if (failures.length) throw new RequiredObserverError('flush', new AggregateError(failures));
  }
}
