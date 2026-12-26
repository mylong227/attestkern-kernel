/**
 * 上下文工程策略降档阶梯判据（M63）：软预算越档 + 阶梯启用 ⇒ 第 2 级（shapers 激进裁剪）
 * 与第 3 级（强制压缩）生效；阶梯关闭或降档未置位时恒不生效。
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

const makeBuilder = (
  options: {
    readonly degrade?: boolean;
    readonly policy?: ResolvedContextPolicy;
  } = {},
): { builder: StepContextBuilder; compact: ReturnType<typeof vi.fn> } => {
  const log = new AppendOnlyEventLog();
  log.hydrate([userEvent('任务甲')]);
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess');
  const compact = vi.fn(async () => ({ messages: [], compacted: false, state: undefined }));
  const deps = {
    model: { name: 'fake', generate: async () => ({ text: 'x' }) },
    tools: { name: 'fake-tools', list: () => [], execute: async () => ({ callId: '', ok: true }) },
    approvals: {},
    sandbox: {},
    recorder,
    sessionId: 'sess',
    compactor: { compact } as unknown as ContextProjectionDeps['compactor'],
    ...(options.degrade === true
      ? { budgetDegrade: { shouldDegrade: true } as BudgetDegradeSignal }
      : {}),
    ...(options.policy !== undefined ? { contextPolicy: options.policy } : {}),
  } as unknown as ContextProjectionDeps;
  return { builder: new StepContextBuilder(deps), compact };
};

const LADDER_ON: ResolvedContextPolicy = {
  degradeLadder: { shapersAggressive: true, compactionForce: true },
  cacheGuard: { hitRateFloor: undefined },
};

test('m63-context-policy: 第 2/3 级——降档 + 阶梯启用 ⇒ aggressive 裁剪 + 强制压缩同时生效', async () => {
  const shapersSpy = vi.spyOn(ContextShapers, 'apply');
  const { builder, compact } = makeBuilder({ degrade: true, policy: LADDER_ON });
  await builder.buildMessages();
  assert.equal(shapersSpy.mock.calls.at(-1)?.[1]?.aggressive, true);
  assert.equal(compact.mock.calls[0]?.[3], true);
  shapersSpy.mockRestore();
});

test('m63-context-policy: 降档未置位时阶梯不自发启用（只有软预算越档才收紧）', async () => {
  const shapersSpy = vi.spyOn(ContextShapers, 'apply');
  const { builder, compact } = makeBuilder({ policy: LADDER_ON });
  await builder.buildMessages();
  assert.equal(shapersSpy.mock.calls.at(-1)?.[1]?.aggressive, false);
  assert.equal(compact.mock.calls[0]?.[3], false);
  shapersSpy.mockRestore();
});

test('m63-context-policy: 两级可独立启用——只开第 3 级 ⇒ 压缩强制但裁剪保持保守', async () => {
  const shapersSpy = vi.spyOn(ContextShapers, 'apply');
  const { builder, compact } = makeBuilder({
    degrade: true,
    policy: {
      degradeLadder: { shapersAggressive: false, compactionForce: true },
      cacheGuard: { hitRateFloor: undefined },
    },
  });
  await builder.buildMessages();
  assert.equal(shapersSpy.mock.calls.at(-1)?.[1]?.aggressive, false);
  assert.equal(compact.mock.calls[0]?.[3], true);
  shapersSpy.mockRestore();
});
