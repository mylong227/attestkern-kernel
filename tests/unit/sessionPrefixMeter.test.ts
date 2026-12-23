/**
 * 会话级前缀计量器判据：跨回合（含 resume）复用同一计量器——「相邻请求」口径真正
 * 覆盖 provider 缓存的主要命中面。
 *
 * 2026-11-22 收敛：跨回合状态从 `SessionSlotRegistry`（静态 WeakMap + LRU）迁到
 * `SessionStateStore`（Agent 实例持有）。本判据覆盖：
 *  1. 同一 store 内同会话恒同一状态、不同会话隔离；
 *  2. 不同 store（不同 Agent/Runtime）同 sessionId 也互不串；
 *  3. LRU 上限与续命语义；
 *  4. 跨 StepRunner 的计量器复用（跨回合首请求有基准）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SessionStateStore } from '../../src/kernel/core/session/sessionStateStore.ts';
import type { SessionScopedState } from '../../src/kernel/core/session/sessionScopedState.ts';
import { StepRunner } from '../../src/kernel/composition/stepRunner.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { RepoMapContextEngine } from '../../src/kernel/context/repoMap/repoMapContextEngine.ts';
import type { ModelOutput, ModelPort, ModelRequest } from '../../src/contracts/ports/model/model.ts';

const SESSION = 's-prefix-meter-cross-turn';

/** 恒定文本模型（读数只看前缀测量面）。 */
const echoModel: ModelPort = {
  name: 'echo',
  generate: async (_request: ModelRequest): Promise<ModelOutput> => ({ text: '完成' }),
};

/** 组装一个 StepRunner（同 sessionState 即取同一会话状态）。 */
const runnerOf = (sessionId: string, sessionState?: SessionScopedState): StepRunner =>
  new StepRunner({
    model: echoModel,
    tools: { name: 'none', list: () => [], execute: async (call) => ({ callId: call.id, ok: true, output: 'ok' }) },
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    repoMapContext: new RepoMapContextEngine(),
    recorder: new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), sessionId),
    sessionId,
    ...(sessionState !== undefined ? { sessionState } : {}),
  });

test('session-state: 同会话同实例 / 不同会话隔离 / 计数如实', () => {
  const store = new SessionStateStore();
  const first = store.of(SESSION);
  assert.equal(store.of(SESSION), first, '同会话必须取同一实例');
  assert.notEqual(store.of('other'), first, '不同会话必须不同实例');
  assert.equal(store.size(), 2, '观测出口如实计数');
});

test('session-state: 不同 store 同 sessionId 互不串（Agent 间隔离，无进程级静态状态）', () => {
  const storeA = new SessionStateStore();
  const storeB = new SessionStateStore();
  assert.notEqual(storeA.of(SESSION), storeB.of(SESSION), '跨 store 必须是不同实例');
  assert.equal(storeA.size(), 1);
  assert.equal(storeB.size(), 1);
});

test('session-state: LRU 上限——超限恰好驱逐一个最旧项、续命项保留', () => {
  const store = new SessionStateStore();
  for (let index = 0; index < SessionStateStore.MAX_SESSIONS; index += 1) {
    store.of(`/lru-${String(index)}`);
  }
  assert.equal(store.size(), SessionStateStore.MAX_SESSIONS);
  // 续命 s0：此时最旧变为 s1。
  const s0 = store.of('/lru-0');
  assert.equal(store.size(), SessionStateStore.MAX_SESSIONS);
  store.of('/lru-new');
  assert.equal(store.size(), SessionStateStore.MAX_SESSIONS, '超限后容量必须恒定');
  assert.equal(store.of('/lru-0'), s0, '刚续命的会话必须保留原实例');
});

test('session-state: 跨 StepRunner 共用计量器——跨回合首请求有基准，新会话不串', async () => {
  const store = new SessionStateStore();
  const first = runnerOf(SESSION, store.of(SESSION));
  await first.run({ sessionId: SESSION, workspaceRoot: process.cwd() });
  assert.equal(first.contextOfLastStep?.prefixReuseRatio, undefined, '会话首请求必须无基准');

  // 第二「回合」= 新 StepRunner、同一会话状态（resume 形态）。
  const second = runnerOf(SESSION, store.of(SESSION));
  await second.run({ sessionId: SESSION, workspaceRoot: process.cwd() });
  assert.ok(
    second.contextOfLastStep?.prefixReuseRatio !== undefined,
    '跨回合首请求必须继承上一回合基准（复用率可测）',
  );

  // 换会话：从零起算（不串旧会话基准）。
  const freshSession = `${SESSION}-fresh`;
  const fresh = runnerOf(freshSession, store.of(freshSession));
  await fresh.run({ sessionId: freshSession, workspaceRoot: process.cwd() });
  assert.equal(fresh.contextOfLastStep?.prefixReuseRatio, undefined, '新会话首请求必须无基准');
});
