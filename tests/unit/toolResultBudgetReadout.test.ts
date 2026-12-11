/**
 * 工具结果预算读数判据（M94）：回合计量器零事件 absent、台账覆盖式单槽 + Σ 只累计带
 * 观测值的读数、管线 spill 埋点（替换才计量）、spill 与 trim **不叠加**口径钉住、
 * 哨兵 context 分区预算读数呈现（absent ≠ degraded）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolResultBudgetMeter } from '../../src/kernel/observability/toolResultBudgetMeter.ts';
import { ToolResultBudgetLedger } from '../../src/kernel/observability/toolResultBudgetLedger.ts';
import { ToolResultPipeline } from '../../src/kernel/core/loop/toolResultPipeline.ts';
import { ToolResultSpiller } from '../../src/kernel/context/toolResultSpiller.ts';
import { SpillPolicy } from '../../src/kernel/context/spillPolicy.ts';
import { KernelSentinel } from '../../src/kernel/bootstrap/kernelSentinel.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { SpillPort } from '../../src/contracts/ports/memory/spill/spillPort.ts';
import type { AttestKernel } from '../../src/index.ts';
import type { KernelHealthSection } from '../../src/contracts/ports/composition/kernelHealth/kernelHealthSection.ts';

/** 哨兵替身内核：context 分区探测所需只读面。 */
const fakeKernel = (): AttestKernel =>
  ({
    config: {},
    runtime: { sandbox: { name: 'fake' }, embedding: undefined },
    receipts: undefined,
    telemetry: undefined,
    agent: { runningSessionIds: () => [] as readonly string[] },
  }) as unknown as AttestKernel;

const contextOf = (kernel: AttestKernel, input: { budgetReadout?: () => unknown } = {}): KernelHealthSection =>
  new KernelSentinel({
    kernel,
    ...(input.budgetReadout !== undefined
      ? { budgetReadout: input.budgetReadout as () => undefined }
      : {}),
  })
    .report()
    .sections.find((section) => section.name === 'context')!;

/** 内存外溢后端替身：落盘返回定位句柄（bytes = 原文字节数，可断言字节差）。 */
const memorySpill = (): SpillPort => {
  let seq = 0;
  return {
    name: 'memory-spill-stub',
    async spill(content: string) {
      seq += 1;
      return { id: `spill://${seq}`, bytes: Buffer.byteLength(content, 'utf8') };
    },
    async read() {
      return undefined;
    },
  };
};

test('m94-budget-readout: 计量器零事件 absent——没发生就如实缺省，不臆造 0', () => {
  const meter = new ToolResultBudgetMeter();
  assert.equal(meter.readout(), undefined);
});

test('m94-budget-readout: 台账覆盖式单槽 + Σ 只累计带观测值的读数', () => {
  const ledger = new ToolResultBudgetLedger();
  assert.equal(ledger.latest(), undefined);
  assert.equal(ledger.totals(), undefined);
  ledger.record({
    recordedAtMs: 1,
    spilledResults: 2,
    spilledBytesSaved: 40_000,
    trimmedToolResults: 1,
    trimmedMessages: 0,
    snippedToolResults: 0,
    trimmedCharsSaved: 12_000,
  });
  ledger.record({ recordedAtMs: 2, spilledResults: 1, spilledBytesSaved: 5_000 });
  const latest = ledger.latest();
  assert.equal(latest?.recordedAtMs, 2);
  assert.equal(latest?.spilledResults, 1);
  const totals = ledger.totals();
  assert.equal(totals?.spilledResults, 3);
  assert.equal(totals?.spilledBytesSaved, 45_000);
  assert.equal(totals?.trimmedToolResults, 1);
  assert.equal(totals?.trimmedCharsSaved, 12_000);
  // 防御性：无任何观测字段的读数只进 latest 不进 Σ（「没发生」≠「发生且为 0」）。
  ledger.record({ recordedAtMs: 3 });
  assert.equal(ledger.latest()?.recordedAtMs, 3);
  assert.equal(ledger.totals()?.spilledResults, 3);
});

test('m94-budget-readout: 管线 spill 埋点——替换才计量，节省 = 原文字节 − 替换文本字节', async () => {
  const meter = new ToolResultBudgetMeter();
  const pipeline = new ToolResultPipeline({
    spiller: new ToolResultSpiller(memorySpill(), { maxInlineBytes: 100, previewBytes: 40 }),
    budgetMeter: meter,
  });
  const big: ToolResult = { callId: 'c1', ok: true, output: 'x'.repeat(400) };
  // 非 COMPRESSED_TOOLS 工具名：预览 = 纯头部截断，替换文本 = spillNotice（预览 + 定位符）。
  const prepared = await pipeline.prepare('read_file', big, 's1');
  const small: ToolResult = { callId: 'c2', ok: true, output: 'tiny' };
  await pipeline.prepare('read_file', small, 's1');
  const readout = meter.readout();
  assert.equal(readout?.spilledResults, 1);
  const expectedSaved =
    Buffer.byteLength(big.output as string, 'utf8') -
    Buffer.byteLength(prepared.result.output as string, 'utf8');
  assert.ok(expectedSaved > 0);
  assert.equal(readout?.spilledBytesSaved, expectedSaved);
});

test('m94-budget-readout: spill 后不再 trim——同一内容不重复处理（口径不变量）', () => {
  // 不变量：spill 发生在落盘时（字节口径，预览 ≤ previewBytes），构建期 trim 阈值
  // （字符口径，24K 起）恒高于 previewBytes ⇒ 已 spill 的预览不会被二次裁剪。
  const policy = new SpillPolicy({ maxInlineBytes: 100, previewBytes: 40 });
  const preview = policy.preview('y'.repeat(400));
  assert.ok(policy.byteLength(preview) <= 40);
  // 构建期 trim 的最小阈值（ContextShapers.DEFAULT_MAX_TOOL_CHARS = 24,000 字符）远大于
  // 预览字节 ⇒ 预览在 trim 路径恒原样通过（两处决策无重叠带）。
  assert.ok(policy.byteLength(preview) < 24_000);
});

test('m94-budget-readout: 装配期语义复核——previewBytes 超 trim 阈值即 ConfigError（review-r13 P1-1）', async () => {
  // 跨字段 fail-closed：宿主把 spillPreviewBytes 配到 24,000（trim 阈值）以上时，
  // 外溢预览可能被构建期二次裁剪——组装器必须在装配点拒绝，而非静默放过。
  const { CorePortsAssembler } = await import('../../src/kernel/config/corePortsAssembler.ts');
  const { ConfigError } = await import('../../src/kernel/config/configError.ts');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-spill-ceiling-'));
  const partial = { workspaceRoot, spillPreviewBytes: 24_001 } as never;
  const withinCeiling = { workspaceRoot, spillPreviewBytes: 24_000 } as never;
  assert.throws(
    () => CorePortsAssembler.assembleCorePorts(partial),
    (error: unknown) => error instanceof ConfigError && error.message.includes('spillPreviewBytes'),
    'previewBytes 超上限必须装配失败',
  );
  // 边界内（= 阈值）合法通过：预览字符 ≤ 阈值，不变量仍成立。
  assert.doesNotThrow(() => CorePortsAssembler.assembleCorePorts(withinCeiling));
});

test('m94-budget-readout: 哨兵 context 分区呈现预算读数（absent ≠ degraded）', () => {
  const ledger = new ToolResultBudgetLedger();
  const without = contextOf(fakeKernel());
  assert.equal((without.detail as Record<string, unknown>)['budget'], undefined);
  assert.equal(without.status, 'absent');
  ledger.record({ recordedAtMs: 7, spilledResults: 1, spilledBytesSaved: 900 });
  const withReadout = contextOf(fakeKernel(), {
    budgetReadout: () => ledger.latest(),
  });
  assert.equal(withReadout.status, 'absent'); // detail 级信息：有读数也不升级状态
  const budget = (withReadout.detail as Record<string, unknown>)['budget'] as {
    spilledResults: number;
    spilledBytesSaved: number;
  };
  assert.equal(budget.spilledResults, 1);
  assert.equal(budget.spilledBytesSaved, 900);
});
