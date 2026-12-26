/**
 * 上下文工程策略等价判据（M63）：缺省策略（两级全关）与策略未注入在降档信号置位时
 * **字节级等价**——aggressive 裁剪与强制压缩都不随降档自发启用（阶梯第 2/3 级是显式 opt-in）。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { StepContextBuilder } from '../../src/kernel/context/stepContextBuilder.ts';
import { ContextShapers } from '../../src/kernel/context/contextShapers.ts';
import type { ContextProjectionDeps } from '../../src/kernel/core/stepTypes/contextProjectionDeps.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { ResolvedContextPolicy } from '../../src/contracts/ports/config/resolvedContextPolicy.ts';
import type { BudgetDegradeSignal } from '../../src/contracts/ports/model/budgetDegrade/budgetDegradeSignal.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';

const userEvent = (content: string): SessionEvent =>
  ({
    id: `e-${content.slice(0, 4)}`,
    ts: '2026-11-14T00:00:00.000Z',
    type: 'user',
    payload: { content },
  }) as unknown as SessionEvent;

/** 强制压缩捕获器：记录 compact 收到的 forceCompaction 实参。 */
const makeCompactor = (): {
  compact: ReturnType<typeof vi.fn>;
} => ({
  compact: vi.fn(async () => ({ messages: [], compacted: false, state: undefined })),
});

const makeBuilder = (
  options: {
    readonly degrade?: boolean;
    readonly policy?: ResolvedContextPolicy;
  } = {},
): { builder: StepContextBuilder; compact: ReturnType<typeof vi.fn> } => {
  const log = new AppendOnlyEventLog();
  log.hydrate([userEvent('任务甲')]);
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess');
  const compactor = makeCompactor();
  const deps = {
    model: { name: 'fake', generate: async () => ({ text: 'x' }) },
    tools: { name: 'fake-tools', list: () => [], execute: async () => ({ callId: '', ok: true }) },
    approvals: {},
    sandbox: {},
    recorder,
    sessionId: 'sess',
    compactor: { compact: compactor.compact } as unknown as ContextProjectionDeps['compactor'],
    ...(options.degrade === true
      ? { budgetDegrade: { shouldDegrade: true } as BudgetDegradeSignal }
      : {}),
    ...(options.policy !== undefined ? { contextPolicy: options.policy } : {}),
  } as unknown as ContextProjectionDeps;
  return { builder: new StepContextBuilder(deps), compact: compactor.compact };
};

test('m63-context-policy: 缺省等价——降档置位但策略缺省（两级全关）⇒ 裁剪/压缩行为与无降档基线一致', async () => {
  const shapersSpy = vi.spyOn(ContextShapers, 'apply');
  // 无策略 + 降档置位：aggressive 不自发启用（阶梯第 2 级是显式 opt-in）。
  const { builder, compact } = makeBuilder({ degrade: true });
  await builder.buildMessages();
  const degradedCalls = shapersSpy.mock.calls.filter((call) => call[1]?.aggressive === true).length;
  assert.equal(degradedCalls, 0);
  assert.equal(compact.mock.calls[0]?.[3], false);
  shapersSpy.mockRestore();
});

test('m63-context-policy: 策略全关显式注入 + 降档 ⇒ 与策略未注入字节级一致（消息面）', async () => {
  const offPolicy: ResolvedContextPolicy = {
    degradeLadder: { shapersAggressive: false, compactionForce: false },
    cacheGuard: { hitRateFloor: undefined },
  };
  const baseline = await makeBuilder({ degrade: true }).builder.buildMessages();
  const explicit = await makeBuilder({ degrade: true, policy: offPolicy }).builder.buildMessages();
  assert.deepEqual(explicit, baseline);
});

test('m63-context-policy: 阶梯启用路径——forceCompaction 语义不变（LR-03 逃生口仍直通）', async () => {
  const shapersSpy = vi.spyOn(ContextShapers, 'apply');
  // forceCompaction=true（端点 prompt-too-long 主动压缩）不受策略影响：恒 aggressive + 恒强制压缩。
  const { builder, compact } = makeBuilder({ degrade: true });
  await builder.buildMessages(undefined, true);
  assert.equal(compact.mock.calls[0]?.[3], true);
  assert.equal(shapersSpy.mock.calls.at(-1)?.[1]?.aggressive, true);
  shapersSpy.mockRestore();
});
