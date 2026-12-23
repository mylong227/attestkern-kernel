/**
 * attestkern-500a / core 残余补测：日志空行、参数规范化兜底、清单/会话状态/成本信封/词表、
 * 取消令牌缺省原因、steering 上限、diff 基线、调度器默认值、落盘器、泄漏检测、工具执行守卫。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';
import { CancelledError } from '../../../../src/kernel/core/loop/cancelledError.ts';
import { CancellationToken } from '../../../../src/kernel/core/loop/cancellationToken.ts';
import { EffectJournal } from '../../../../src/kernel/adapters/storage/effectJournal.ts';
import { EventPersister } from '../../../../src/kernel/core/loop/eventPersister.ts';
import { LoopGuard } from '../../../../src/kernel/core/loop/loopGuard.ts';
import { NativeTokenAccounting } from '../../../../src/kernel/core/nativeTokenAccounting.ts';
import { SelfChecklist } from '../../../../src/kernel/core/selfChecklist.ts';
import { SessionStateStore } from '../../../../src/kernel/core/session/sessionStateStore.ts';
import { SteeringQueue } from '../../../../src/kernel/core/steering/steeringQueue.ts';
import { InterjectionLexicon } from '../../../../src/kernel/core/steering/interjectionLexicon.ts';
import { ToolExecutionGuard } from '../../../../src/kernel/core/loop/toolExecutionGuard.ts';
import { ToolOutputLeak } from '../../../../src/kernel/core/loop/toolOutputLeak.ts';
import { ToolScheduler } from '../../../../src/kernel/core/loop/toolScheduler.ts';
import { TurnCostEnvelope } from '../../../../src/kernel/core/loop/turnCostEnvelope.ts';
import { InterruptedToolCalls } from '../../../../src/kernel/core/interruptedToolCalls.ts';
import { TurnDiffTracker } from '../../../../src/kernel/core/turnDiffTracker.ts';
import { ToolResultRecorder } from '../../../../src/kernel/core/loop/toolResultRecorder.ts';
import { StepEffectRecorder } from '../../../../src/kernel/core/loop/stepEffectRecorder.ts';
import { RunManifestBuilder } from '../../../../src/kernel/core/runManifestBuilder.ts';
import { PoisonToolTracker } from '../../../../src/kernel/core/loop/poisonToolTracker.ts';
import { AgentTurnSetup } from '../../../../src/kernel/core/agentTurnSetup.ts';
import { EffectExecutor } from '../../../../src/kernel/core/effects/effectExecutor.ts';
import { ToolResultPipeline } from '../../../../src/kernel/security/toolResultPipeline.ts';

const tempDirs: string[] = [];

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-500a-core-'));
  tempDirs.push(dir);
  return dir;
};

const contextOf = (signal?: AbortSignal): ToolContext => ({
  sessionId: 's1',
  workspaceRoot: process.cwd(),
  ...(signal === undefined ? {} : { signal }),
});

const callOf = (id: string, name = 'read'): ToolCall => ({
  id,
  name,
  arguments: {},
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('EffectJournal.open：空行跳过，纯空行文件可正常打开', () => {
  const path = join(tempDir(), 'effects.jsonl');
  writeFileSync(path, '\n\n  \n', 'utf8');
  assert.ok(EffectJournal.open(path) instanceof EffectJournal);
});

test('LoopGuard.canonicalArgs：无法序列化（BigInt）时返回退化指纹而非抛错', () => {
  const signature = LoopGuard.canonicalArgs({ b: 2n as never, a: 1 });
  assert.match(signature, /^\[uncanonicalizable:TypeError:a,b\]$/u);
});

test('SelfChecklist：判据不过时 fail-closed 且错误含判据 id', async () => {
  const checklist = new SelfChecklist().criterion('x', 'x', () => false);
  await assert.rejects(() => checklist.assertDone(), /x\(验证返回 false\)/u);
});

test('SessionStateStore：of/close/clear 与未知会话 close 返回 false', () => {
  const store = new SessionStateStore();
  const state = store.of('s1');
  assert.ok(state !== undefined);
  assert.equal(store.size(), 1);
  assert.equal(store.close('missing'), false);
  assert.equal(store.close('s1'), true);
  assert.equal(store.size(), 0);
  store.of('s2');
  store.clear();
  assert.equal(store.size(), 0);
});

test('TurnCostEnvelope：读数缺失 fail-open，limit 透出配置', () => {
  let reads = 0;
  const flaky = {
    get spentUsd(): number | undefined {
      reads += 1;
      return reads === 1 ? 0 : undefined;
    },
  };
  const missing = new TurnCostEnvelope(flaky, 1);
  missing.begin();
  assert.equal(missing.exceeded(), false);
  assert.equal(missing.limit, 1);
});

test('NativeTokenAccounting：配置优先，其次环境变量真值表（阶段4-d-5：env 在启动期 configFactory 解析）', () => {
  assert.equal(NativeTokenAccounting.enabled(true), true);
  assert.equal(NativeTokenAccounting.enabled(false), false);
  assert.equal(NativeTokenAccounting.enabled(undefined, () => ' TRUE '), true);
  assert.equal(NativeTokenAccounting.enabled(undefined, () => '1'), true);
  assert.equal(NativeTokenAccounting.enabled(undefined, () => '0'), false);
  assert.equal(NativeTokenAccounting.enabled(undefined, () => undefined), false);
  // 缺省读取器确定性无值（core 不再缺省读进程 env）。
  assert.equal(NativeTokenAccounting.enabled(undefined), false);
  // 启动期真值表：configFactory 经 resolveFlag 解析同一口径。
  assert.equal(NativeTokenAccounting.resolveFlag(' TRUE '), true);
  assert.equal(NativeTokenAccounting.resolveFlag('true'), true);
  assert.equal(NativeTokenAccounting.resolveFlag('0'), false);
  assert.equal(NativeTokenAccounting.resolveFlag(undefined), false);
});

test('InterjectionLexicon.resolve：未配置返回出厂词表，非对象配置 fail-closed', () => {
  assert.ok(InterjectionLexicon.resolve() !== undefined);
  assert.throws(() => InterjectionLexicon.resolve('x' as never), /interjection 应为对象/u);
});

test('CancellationToken：缺省原因 user、已取消后的 listen/toAbortSignal 与父级联', () => {
  const token = new CancellationToken();
  token.cancel();
  assert.throws(() => token.throwIfAborted(), (error: unknown) => error instanceof CancelledError && error.reason === 'user');
  const seen: string[] = [];
  token.listen((reason) => seen.push(String(reason)));
  assert.deepEqual(seen, ['user']);
  assert.equal(token.toAbortSignal().aborted, true);

  const parent = new CancellationToken();
  const child = parent.child();
  parent.cancel();
  assert.equal((child as unknown as { readonly aborted: boolean }).aborted, true);
});

test('SteeringQueue：达到上限后拒绝入队，未知会话 size 为 0', () => {
  const queue = new SteeringQueue();
  assert.equal(queue.size('s1'), 0);
  for (let index = 0; index < SteeringQueue.MAX_PENDING_PER_SESSION; index += 1) {
    assert.equal(queue.enqueue('s1', `t${String(index)}`), true);
  }
  assert.equal(queue.size('s1'), SteeringQueue.MAX_PENDING_PER_SESSION);
  assert.equal(queue.enqueue('s1', 'overflow'), false);
  assert.equal(queue.size('missing'), 0);
});

test('TurnDiffTracker：hasBaseline 与空 diff 返回 undefined', () => {
  const tracker = new TurnDiffTracker();
  assert.equal(tracker.hasBaseline('s1', 'a.ts'), false);
  assert.equal(tracker.getUnifiedDiff('s1'), undefined);

  tracker.recordBaseline('s1', 'same.ts', 'same');
  tracker.noteWrite('s1', 'same.ts', 'same');
  assert.equal(tracker.getUnifiedDiff('s1'), undefined);
  tracker.recordBaseline('s1', 'changed.ts', 'before');
  tracker.noteWrite('s1', 'changed.ts', 'after');
  assert.match(tracker.getUnifiedDiff('s1') ?? '', /changed\.ts/u);
});

test('ToolScheduler：默认并发下限 1，已取消信号阻止派发，取消异常穿透', async () => {
  const scheduler = new ToolScheduler({ maxParallel: 0 });
  const defaults = new ToolScheduler();
  const ok = await defaults.run([callOf('c1'), callOf('c2')], async (call: ToolCall) => ({
    callId: call.id,
    ok: true,
  }));
  assert.equal(ok.length, 2);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => scheduler.run([callOf('c1')], async () => ({ callId: 'c1', ok: true }), controller.signal),
    (error: unknown) => error instanceof CancelledError,
  );

  const cancelError = new CancelledError('user');
  const parallel = new ToolScheduler({ maxParallel: 2, parallelCapable: () => true });
  await assert.rejects(
    () =>
      parallel.run([callOf('c2', 'read_file'), callOf('c3', 'glob')], async () => {
        throw cancelError;
      }),
    (error: unknown) => error === cancelError,
  );
});

test('ToolOutputLeak：无可比片段返回 undefined，事件侧跳过畸形 payload', () => {
  assert.equal(ToolOutputLeak.leakOf('task', []), undefined);
  assert.equal(ToolOutputLeak.leakOf('abcdefghij', ['x'], 4), undefined);
  assert.equal(ToolOutputLeak.leakOf('abcdefghij', ['zzzz'], 4), undefined);
  assert.equal(ToolOutputLeak.leakOf('abcdefghij', ['cdefg'], 4), 'cdef');
  const events = [
    { id: 'e1', type: 'tool_result', sessionId: 's', timestamp: 'x', seq: 1, payload: {} },
    { id: 'e2', type: 'tool_result', sessionId: 's', timestamp: 'x', seq: 2, payload: { ok: true, output: '' } },
    { id: 'e3', type: 'tool_result', sessionId: 's', timestamp: 'x', seq: 3, payload: { ok: true, output: 'secret' } },
  ] as unknown as readonly SessionEvent[];
  assert.deepEqual(ToolOutputLeak.recentOutputsOf(events), ['secret']);
});

test('EventPersister：默认延迟/原子追加分支、失败降级与 dispose 幂等', async () => {
  const saved: (readonly SessionEvent[])[] = [];
  let failSave = true;
  const storage = {
    name: 'stub',
    save: async (_sessionId: string, events: readonly SessionEvent[]) => {
      saved.push(events);
      if (failSave) throw new Error('disk full');
    },
    load: async () => [],
    listSessions: async () => [],
  } as unknown as StoragePort;
  const events = [
    { id: 'e1', type: 'user', sessionId: 's', timestamp: 'x', seq: 1, payload: {} },
  ] as unknown as readonly SessionEvent[];

  const persister = new EventPersister(storage, 's', () => events);
  assert.equal(persister.savedCount, 0);
  persister.schedule();
  persister.schedule();
  await persister.flush();
  assert.equal(saved.length, 1);
  assert.match(persister.failureReason() ?? '', /disk full/u);
  failSave = false;
  await persister.flush();
  assert.equal(persister.failureReason(), 'disk full');
  persister.dispose();
  persister.dispose();
  await persister.flush();

  const appended: number[] = [];
  const atomicStorage = {
    name: 'atomic',
    atomicAppend: true,
    save: async () => undefined,
    append: async (_sessionId: string, _events: readonly SessionEvent[], from: number) => {
      appended.push(from);
    },
  } as unknown as StoragePort;
  const atomic = new EventPersister(atomicStorage, 's', () => events);
  await atomic.flush();
  assert.deepEqual(appended, [0]);

  const conflictStorage = {
    name: 'conflict',
    atomicAppend: true,
    save: async () => undefined,
    append: async () => {
      throw new Error('conflict');
    },
  } as unknown as StoragePort;
  const conflict = new EventPersister(conflictStorage, 's', () => events);
  await conflict.flush();
  assert.match(conflict.failureReason() ?? '', /conflict/u);

  const noDelay = new EventPersister(storage, 's', () => events, { batchDelayMs: 0 });
  noDelay.schedule();
  noDelay.dispose();
});

test('EventPersister：非原子后端的追加通道与延迟定时器', async () => {
  let events: readonly SessionEvent[] = [
    { id: 'e1', type: 'user', sessionId: 's', timestamp: 'x', seq: 1, payload: {} },
  ] as unknown as readonly SessionEvent[];
  const appended: number[] = [];
  const saved: number[] = [];
  const storage = {
    name: 'appendable',
    save: async (_sessionId: string, snapshot: readonly SessionEvent[]) => {
      saved.push(snapshot.length);
    },
    append: async (_sessionId: string, _snapshot: readonly SessionEvent[], from: number) => {
      appended.push(from);
      if (from === 1) throw new Error('prefix mismatch');
    },
  } as unknown as StoragePort;
  const persister = new EventPersister(storage, 's', () => events, { batchDelayMs: 0 });
  await persister.flush();
  assert.deepEqual(saved, [1]);

  events = [...events, { id: 'e2', type: 'user', sessionId: 's', timestamp: 'x', seq: 2, payload: {} }] as unknown as readonly SessionEvent[];
  await persister.flush();
  assert.deepEqual(appended, [1]);
  assert.deepEqual(saved, [1, 2], '追加失败回退全量');
  await persister.flush();
  assert.deepEqual(saved, [1, 2], '长度未变即跳过');

  const timer = new EventPersister(storage, 's', () => events, { batchDelayMs: 1 });
  timer.schedule();
  await new Promise((resolve) => setTimeout(resolve, 20));
  timer.dispose();
});

test('EventPersister：空快照跳过、getEvents 抛错降级、rewindTo 强制重写', async () => {
  let events: readonly SessionEvent[] = [];
  const saves: number[] = [];
  const storage = {
    name: 'stub',
    save: async (_sessionId: string, snapshot: readonly SessionEvent[]) => {
      saves.push(snapshot.length);
    },
  } as unknown as StoragePort;
  const persister = new EventPersister(storage, 's', () => events);
  await persister.flush();
  assert.deepEqual(saves, []);
  assert.equal(persister.hasUnsaved(events), false);

  events = [{ id: 'e1', type: 'user', sessionId: 's', timestamp: 'x', seq: 1, payload: {} }] as unknown as readonly SessionEvent[];
  assert.equal(persister.hasUnsaved(events), true);
  await persister.rewindTo(0);
  assert.deepEqual(saves, [1]);

  const throwing = new EventPersister(storage, 's', () => {
    throw new Error('snapshot unavailable');
  });
  await throwing.flush();
  assert.equal(throwing.failureReason(), undefined);
  throwing.dispose();
  await throwing.rewindTo(0);
});

test('ToolExecutionGuard：缺省看门狗、无信号路径与非 Error 瞬态错误重试', async () => {
  let attempts = 0;
  const guard = new ToolExecutionGuard({
    execute: async () => {
      attempts += 1;
      throw 'ECONNRESET during fetch';
    },
  } as never, undefined);
  await assert.rejects(() => guard.execute(callOf('c1', 'read_file'), contextOf()));
  assert.equal(attempts, 2);

  const aborted = new AbortController();
  aborted.abort();
  const cancelled = new ToolExecutionGuard({
    execute: async () => ({ callId: 'c2', ok: true }),
  } as never, 0);
  await assert.rejects(
    () => cancelled.execute(callOf('c2', 'write_file'), contextOf(aborted.signal)),
    (error: unknown) => error instanceof CancelledError,
  );
});


test('ToolResultRecorder：横切暂存、回滚墓碑三档 note、post 钩子隔离与 repo-map 失效', async () => {
  const staged: unknown[] = [];
  const rollbacks: unknown[] = [];
  const reports: unknown[] = [];
  let invalidated = 0;
  let turnDiffInvalidated = 0;
  const deps = {
    supervisor: { report: (tool: string, outcome: string, detail: string) => reports.push([tool, outcome, detail]) },
    workspaceRoot: '/ws',
    turnDiff: {
      invalidate: () => {
        turnDiffInvalidated += 1;
      },
    },
    repoMapContext: {
      invalidate: () => {
        invalidated += 1;
        throw new Error('invalidate failed');
      },
    },
  } as never;
  const pipeline = {
    prepare: async (_tool: string, result: { readonly callId: string }) => ({
      result,
      files: [{ name: 'f' }],
    }),
  } as never;
  const pairing = {
    stageResult: (result: unknown, files: unknown) => staged.push([result, files]),
    stageRollback: (callId: string, ok: boolean, note: string) => rollbacks.push([callId, ok, note]),
  } as never;
  const recorder = new ToolResultRecorder(deps, pipeline, pairing);

  await recorder.record('read_file', { callId: 'c1', ok: true }, 's');
  assert.equal(staged.length, 1);

  recorder.rollbackTombstone(callOf('r1', 'rollback'), { callId: 'r1', ok: true, output: 'out' }, 's');
  recorder.rollbackTombstone(callOf('r2', 'rollback'), { callId: 'r2', ok: false, error: 'bad' }, 's');
  recorder.rollbackTombstone(callOf('r3', 'rollback'), { callId: 'r3', ok: false }, 's');
  assert.equal(rollbacks.length, 3);
  assert.equal(reports.length, 3);
  assert.equal(turnDiffInvalidated, 1, '只有成功回滚才失效回合 diff');

  await recorder.postHook({} as never, callOf('h'), { callId: 'h', ok: true });
  (deps as { hooks: unknown }).hooks = {
    post: async () => {
      throw new Error('hook failed');
    },
  };
  await recorder.postHook({} as never, callOf('h'), { callId: 'h', ok: true });
  (deps as { hooks: unknown }).hooks = { post: async () => undefined };
  await recorder.postHook({} as never, callOf('h'), { callId: 'h', ok: true });

  recorder.invalidateRepoMap(callOf('write_file', 'write_file'), { ok: true });
  assert.equal(invalidated, 1);
  recorder.invalidateRepoMap(callOf('read_file', 'read_file'), { ok: true });
  recorder.invalidateRepoMap(callOf('write_file', 'write_file'), { ok: false });
  (deps as { workspaceRoot: string | undefined }).workspaceRoot = undefined;
  recorder.invalidateRepoMap(callOf('write_file', 'write_file'), { ok: true });
});

test('StepEffectRecorder：未启用/纯读零写入、幂等重放去重与 result 落账', () => {
  const journal = EffectJournal.open(join(tempDir(), 'effects.jsonl'));
  const recorder = new StepEffectRecorder(journal);
  assert.equal(recorder.begin(callOf('pure', 'read_file'), 's'), undefined);

  const effectId = recorder.begin(callOf('w1', 'write_file'), 's');
  assert.ok(effectId !== undefined);
  assert.equal(journal.hasIntent(effectId), true);
  assert.equal(recorder.begin(callOf('w1', 'write_file'), 's'), effectId);
  const atMostOnce = recorder.begin(callOf('x1', 'shell'), 's');
  assert.ok(atMostOnce !== undefined);
  recorder.finish(effectId, true);
  assert.equal(journal.hasResult(effectId), true);
  recorder.finish(effectId, true);

  const disabled = new StepEffectRecorder(undefined);
  assert.equal(disabled.begin(callOf('w2', 'write_file'), 's'), undefined);
  disabled.finish(undefined, true);
  disabled.finish('missing', true);
});

test('RunManifestBuilder：工具去重排序、可选字段有无与提示只留哈希', () => {
  const base = {
    workspace: '/ws',
    model: 'm',
    tools: ['b', 'a', 'b'],
    prompt: 'secret prompt',
    planMode: 'normal',
    exposureMode: 'all',
  };
  const minimal = RunManifestBuilder.build(base as never);
  assert.deepEqual(minimal.toolNames, ['a', 'b']);
  assert.equal(minimal.toolCount, 2);
  assert.equal(minimal.promptChars, 'secret prompt'.length);
  assert.equal('reasoning' in minimal, false);
  assert.equal('policySnapshotHash' in minimal, false);

  const full = RunManifestBuilder.build({
    ...base,
    reasoning: 'high',
    policySnapshotHash: 'h',
    now: new Date('2026-01-01T00:00:00.000Z'),
  } as never);
  assert.equal(full.reasoning, 'high');
  assert.equal(full.policySnapshotHash, 'h');
  assert.equal(full.startedAt, '2026-01-01T00:00:00.000Z');
});

test('PoisonToolTracker：连续失败达阈值才提示，成功清零，错误缺省有文案', () => {
  const tracker = new PoisonToolTracker();
  tracker.note('bad', false, 'boom');
  tracker.note('bad', false, undefined);
  assert.deepEqual(tracker.notices(), []);
  tracker.note('bad', false, 'boom');
  assert.equal(tracker.notices().length, 1);
  tracker.note('bad', true, undefined);
  assert.deepEqual(tracker.notices(), []);
});

test('AgentTurnSetup：run/resume 开场顺序、长时程钩子与推理档位透传', async () => {
  const calls: string[] = [];
  const deps = {
    openSession: () => calls.push('open'),
    resolveInterrupted: () => undefined,
    requirePlanning: () => calls.push('planning'),
    beginLongHorizon: () => calls.push('long-horizon'),
  } as never;
  const input = {
    recorder: { user: () => calls.push('user') },
    eventLog: { all: () => [] },
    prompt: 'hello',
    sessionId: 's',
    mode: 'run',
  };
  assert.equal(await AgentTurnSetup.beginTurn(deps, input as never), 'hello');
  assert.deepEqual(calls, ['open', 'planning', 'long-horizon', 'user']);

  const resumeCalls: string[] = [];
  const effective = await AgentTurnSetup.beginTurn(deps, {
    ...input,
    prompt: '   ',
    mode: 'resume',
    recorder: { user: () => resumeCalls.push('user') },
  } as never);
  assert.equal(typeof effective, 'string');
  assert.equal(AgentTurnSetup.executorReasoningEffort('high', 'fix the bug'), 'high');
  assert.equal(typeof AgentTurnSetup.executorReasoningEffort(undefined, 'fix the bug'), 'string');
});

test('EffectExecutor：无沙箱拒绝，审计记录缺省 reason/category 走 logger 出口', async () => {
  const executor = new EffectExecutor();
  await assert.rejects(executor.approve({ kind: 'verify-command', purpose: 'verify', target: 'npm test' } as never));
  const decisions: unknown[] = [];
  const audited = new EffectExecutor({ onDecision: (record: unknown) => decisions.push(record) } as never);
  await assert.rejects(audited.approve({ kind: 'verify-command', purpose: 'verify', target: 'npm test' } as never));
  assert.equal(decisions.length, 1);
  assert.equal((decisions[0] as { allowed: boolean }).allowed, false);
});

test('ToolResultPipeline.redactResult：output/error 命中密钥即打码并重建结果', () => {
  const redact = (
    ToolResultPipeline as unknown as {
      redactResult(result: {
        readonly callId: string;
        readonly ok: boolean;
        readonly output?: string;
        readonly error?: string;
      }): { readonly output?: string; readonly error?: string };
    }
  ).redactResult;
  const secret = `sk-${'a'.repeat(20)}`;
  const both = redact({ callId: 'c1', ok: true, output: `key=${secret}`, error: `bad ${secret}` });
  assert.notEqual(both.output, `key=${secret}`);
  assert.notEqual(both.error, `bad ${secret}`);
  const plain = { callId: 'c2', ok: true, output: 'plain' };
  assert.equal(redact(plain), plain);
});

test('EffectExecutor：沙箱拒绝时记录 reason/category 并抛 EffectDeniedError', async () => {
  const executor = new EffectExecutor({
    sandbox: {
      name: 'deny',
      check: async () => ({ allowed: false, reason: 'blocked', category: 'policy' }),
    },
  } as never);
  await assert.rejects(
    () => executor.approve({ kind: 'verify-command', purpose: 'verify', target: 'npm test' } as never),
    /blocked/u,
  );
});

test('ToolResultPipeline.redactResult：仅 error 命中时只重建 error 字段', () => {
  const redact = (
    ToolResultPipeline as unknown as {
      redactResult(result: {
        readonly callId: string;
        readonly ok: boolean;
        readonly output?: string;
        readonly error?: string;
      }): { readonly output?: string; readonly error?: string };
    }
  ).redactResult;
  const secret = `sk-${'b'.repeat(20)}`;
  const errorOnly = redact({ callId: 'c3', ok: false, error: `bad ${secret}` });
  assert.equal(errorOnly.output, undefined);
  assert.notEqual(errorOnly.error, `bad ${secret}`);
});

test('InterruptedToolCalls：悬空调用缺名字时以 ? 占位', () => {
  const events = [
    { id: 'e1', type: 'tool_call', sessionId: 's', timestamp: 'x', seq: 1, payload: { callId: 'c1' } },
  ] as unknown as readonly SessionEvent[];
  assert.deepEqual(InterruptedToolCalls.pendingOf(events), [{ callId: 'c1', name: '?' }]);
});

