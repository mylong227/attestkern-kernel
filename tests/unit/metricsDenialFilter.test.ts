/**
 * `attestkern.tool.errors` 的口径判据（2026-11-11 审计 P2 闭环）。
 *
 * 旧实现把所有 `tool_result.ok !== true` 计成工具错误 ⇒ 策略拒绝（用户拒绝/沙箱/RBAC）与
 * 「命令跑完但非零退出」（模型刚写的红测试）都会把错误指标顶起来。这两类在监督健康信号里
 * 明确**不是**工具健康失败；指标口径必须与它同源，否则仪表盘在正常红测时系统性虚高。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MetricsCollectingEventPort } from '../../src/kernel/observability/metricsCollectingEventPort.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import type { OtlpMetricsExporter } from '../../src/kernel/observability/otlpMetricsExporter.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

/** 记账导出器（只收集指标名，不做 OTLP 序列化）。 */
class RecordingExporter {
  public readonly names: string[] = [];

  /**
   * @param name 指标名。
   * @returns 无返回值。
   */
  public record(name: string): void {
    this.names.push(name);
  }

  /**
   * @returns 完成。
   */
  public async flush(): Promise<void> {
    return undefined;
  }
}

/** 造一个 tool_result 事件（本用例只关心 payload 分类）。 */
const toolResult = (payload: Record<string, unknown>): SessionEvent =>
  ({ id: 'e1', type: 'tool_result', at: '2026-11-11T00:00:00.000Z', sessionId: 's', payload }) as unknown as SessionEvent;

/** 构造端口与记账导出器。 */
const harness = (): { recorder: RecordingExporter; port: MetricsCollectingEventPort } => {
  const recorder = new RecordingExporter();
  const port = new MetricsCollectingEventPort({
    inner: new SilentEventPort(),
    exporter: recorder as unknown as OtlpMetricsExporter,
    flushEvery: 10_000,
  });
  return { recorder, port };
};

test('tool.errors：策略拒绝 / 沙箱拒绝 / 非零退出不计为工具失败', () => {
  const { recorder, port } = harness();
  port.emit(toolResult({ ok: false, error: '策略拒绝（shell）：用户拒绝' }));
  port.emit(toolResult({ ok: false, error: 'sandbox 拒绝（shell）：越界' }));
  port.emit(toolResult({ ok: false, error: '任意文本', errorCode: 'sandbox-denial' }));
  port.emit(toolResult({ ok: false, error: 'test failed', exitCode: 1 }));
  assert.deepEqual(
    recorder.names.filter((name) => name === 'attestkern.tool.errors'),
    [],
    '拒绝与非零退出都不是工具健康失败',
  );
});

test('tool.errors：真实执行失败仍计入（放宽不能变成漏报）', () => {
  const { recorder, port } = harness();
  port.emit(toolResult({ ok: false, error: 'EACCES: permission denied, open x' }));
  port.emit(toolResult({ ok: false, error: '工具执行超时（看门狗）' }));
  port.emit(toolResult({ ok: true, output: 'fine' }));
  assert.equal(
    recorder.names.filter((name) => name === 'attestkern.tool.errors').length,
    2,
    '真实失败必须计入；成功不得计入',
  );
});
