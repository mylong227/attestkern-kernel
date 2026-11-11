import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { OtlpMetricsExporter } from './otlpMetricsExporter.ts';
import { SupervisorHealthSignal } from '../supervisor/supervisorHealthSignal.ts';

/** 选项。 */
export interface MetricsCollectingEventPortOptions {
  readonly inner: EventPort;
  readonly exporter: OtlpMetricsExporter;
  /** 每 N 个事件 flush 一次（默认 20）。 */
  readonly flushEvery?: number | undefined;
}

/**
 * 事件端口 → OTLP metrics 装饰器（OBS-01）。
 *
 * 只做计数，不改变事件流；flush 失败不反噬业务（导出器内部静默）。
 * 计数口径：事件类型、工具调用/错误、prompt/completion token。
 */
export class MetricsCollectingEventPort implements EventPort {
  /** 端口名。 */
  public readonly name = 'metrics';
  /** 距上次 flush 的事件数。 */
  private sinceFlush = 0;

  /**
   * @param options 内层端口与导出器。
   */
  public constructor(private readonly options: MetricsCollectingEventPortOptions) {}

  /**
   * 转发事件并计数。
   * @param event 会话事件。
   * @returns 无返回值。
   */
  public emit(event: SessionEvent): void {
    this.options.inner.emit(event);
    this.options.exporter.record('omniharness.events', 1, { type: event.type });
    if (event.type === 'tool_call') {
      const name = (event.payload as { name?: string }).name ?? 'unknown';
      this.options.exporter.record('omniharness.tool.calls', 1, { tool: name });
    }
    if (event.type === 'tool_result') {
      const payload = event.payload as {
        ok?: boolean;
        error?: string;
        errorCode?: string;
        exitCode?: number;
      };
      // 2026-11-11 审计 P2：`omniharness.tool.errors` 只统计**工具健康失败**——策略拒绝
      // （审批/沙箱/RBAC/计划）与「命令跑完但非零退出」都是预期结果（红测试、用户拒绝），
      // 按错误计入会让仪表盘在正常红测时系统性虚高。口径与监督健康信号同源（单一实现）。
      const failed = payload.ok !== true;
      const policyDenial = SupervisorHealthSignal.isPolicyDenial(payload.error, payload.errorCode);
      const commandOutcome = SupervisorHealthSignal.isCommandOutcome({
        ok: payload.ok === true,
        exitCode: payload.exitCode,
      });
      if (failed && !policyDenial && !commandOutcome) {
        // 不把 callId 作为指标属性（2026-11-10 内存审计）：callId 每次调用都唯一，
        // 会让 counters 按调用次数无界增长；错误计数按全局聚合即可，工具维度由 tool.calls 提供。
        this.options.exporter.record('omniharness.tool.errors', 1);
      }
    }
    if (event.type === 'model') {
      const usage = (
        event.payload as { usage?: { promptTokens?: number; completionTokens?: number } }
      ).usage;
      if (usage?.promptTokens !== undefined) {
        this.options.exporter.record('omniharness.tokens.prompt', usage.promptTokens);
      }
      if (usage?.completionTokens !== undefined) {
        this.options.exporter.record('omniharness.tokens.completion', usage.completionTokens);
      }
    }
    this.sinceFlush += 1;
    if (this.sinceFlush >= (this.options.flushEvery ?? 20)) {
      this.sinceFlush = 0;
      void this.options.exporter.flush();
    }
  }

  /**
   * 冲刷 metrics 与内层端口。
   * @returns 完成。
   */
  public async flush(): Promise<void> {
    await this.options.exporter.flush();
    await this.options.inner.flush?.();
  }
}
