/**
 * 事件端口装饰器：把会话事件投影为 OTLP span 并导出（可观测性的**接线点**）。
 *
 * 为什么是这个形状：`EventPort` 是 harness 里唯一的「观测/审计/轨迹」插口，
 * 装饰它即可覆盖 CLI、服务端、子代理全部路径，且**不改变任何既有行为**——
 * 事件原样透传给被装饰端口，导出失败静默（可观测性不得反噬业务）。
 *
 * 触发导出的时机：
 * ① 缓冲攒到导出器的 `maxBatch`（在 `OtlpTraceExporter` 内）；
 * ② 新会话首条事件（`session_meta`）到来时，冲刷上一会话的 span；
 * ③ 调用方显式 `flush()`（`Agent.runTask` 的 finally 会调 `EventPort.flush?.()`）。
 *
 * 未配置端点时不该构造本类：装配层（{@link TraceExporterAssembly}）会保持原端口不变。
 */
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { log } from '../util/api/logging.ts';
import type { TraceExporterPort } from './otlpTraceExporter.ts';
import type { TraceCollectingOptions } from "./traceCollectingEventPort/traceCollectingOptions.ts";
import { TraceSpanBuilder } from './traceSpanBuilder.ts';
export type { TraceCollectingOptions } from "./traceCollectingEventPort/traceCollectingOptions.ts";

/** 事件端口装饰器：透传事件 + 产出并导出 span。 */
export class TraceCollectingEventPort implements EventPort {
  /** 端口标识。 */
  public readonly name = 'trace-collecting';

  /** 被装饰端口。 */
  private readonly inner: EventPort;
  /** 导出器。 */
  private readonly exporter: TraceExporterPort;
  /** span 构造器。 */
  private readonly builder: TraceSpanBuilder;
  /** 当前会话 ID（用于识别会话切换）。 */
  private currentSession: string | null = null;

  /**
   * @param options 选项（被装饰端口 / 导出器 / 构造器）。
   */
  public constructor(options: TraceCollectingOptions) {
    this.inner = options.inner;
    this.exporter = options.exporter;
    this.builder = options.builder ?? new TraceSpanBuilder();
  }

  /**
   * 透传事件并消费为 span；会话切换时先冲刷上一会话。
   *
   * @param event 会话事件。
   * @returns 无返回值（导出为后台进行，失败静默）。
   */
  public emit(event: SessionEvent): void {
    this.inner.emit(event);
    if (
      event.type === 'session_meta' &&
      this.currentSession !== null &&
      this.builder.hasPending()
    ) {
      // 后台冲刷：可观测性不得反噬业务。`flush()` 会把内层端口的失败原样上抛
      //（回执落盘失败由 ActionReceiptRecorder 记账），裸 `void` 会变成宿主级
      // unhandledRejection（Node 默认终止进程）——磁盘故障就会杀死 agent。
      void this.flush().catch((error: unknown) => {
        log.warn('observability.trace.flush_failed', {
          error: String(ErrorMessage.of(error)),
        });
      });
    }
    this.currentSession = event.sessionId;
    this.builder.consume(event);
  }

  /**
   * 冲刷：把已构造的 span 导出并等待导出器清空缓冲；**随后冲刷内层端口**。
   *
   * 2026-12-12 CR P1（环境暴露）：旧实现只 flush 自己，`AgentSessionRuntime.finish`
   * 调到的 `events.flush` 若被本装饰器包住，宿主事件端口的 flush 永远不会执行——
   * OTEL 环境变量一开，`sessionFlushFailSoft` 等判据就会看到 0 次 flush。
   *
   * @returns 导出与内层 flush 完成（无论成败）的 Promise。
   */
  public async flush(): Promise<void> {
    const spans = this.builder.drain();
    if (spans.length > 0) {
      await this.exporter.export(spans);
      await this.exporter.flush();
    }
    await this.inner.flush?.();
  }

  /**
   * 被装饰端口名（可观测性：`trace-collecting(console)`）。
   *
   * @returns 组合后的端口标识。
   */
  public innerName(): string {
    return this.inner.name;
  }
}
