/**
 * 覆盖补测（wave6 / 会话生命周期）：`core/agentSessionRuntime.ts` 的未覆盖出口——
 *  - cancel 的「全部在跑 / 全部预留」双循环；
 *  - reserve 幂等释放器的身份判定（open 收养后旧释放器不得误删）；
 *  - eventsOf 读在跑会话内存事实源；
 *  - open 事务式登记失败的两条回滚路径（rewinder 已建 / 仅 live 已登记）；
 *  - 内存回卷回调：recorder 截断 + 压缩游标对齐 + 持久化器强制重写；
 *  - finish 的原子追加损坏路径（requiresAtomicAppend）与 writeSummary 成功/失败；
 *  - save 的 expectedCount 追加分支与普通全量分支。
 *
 * 全部端口桩注入，不落盘、不起进程。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { AgentSessionRuntime } from '../../../../src/kernel/core/agentSessionRuntime.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { LiveSessionRewindRegistryFactory } from '../../../../src/kernel/core/liveSessionRewindRegistryFactory.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import type { CheckpointManagerPort } from '../../../../src/contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { EventPort } from '../../../../src/contracts/ports/runtime/eventPort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { StoragePort } from '../../../../src/contracts/ports/memory/storage/storagePort.ts';

/** 造一条会话事件。 */
const eventOf = (id: string): SessionEvent => ({
  id,
  type: 'system',
  sessionId: 's',
  timestamp: '2026-01-01T00:00:00.000Z',
  payload: { text: id },
});

/** 内存存储桩（可覆盖 save/load/append/writeSummary）。 */
const storageOf = (overrides: Partial<StoragePort> = {}): StoragePort => ({
  name: 'mem',
  save: async () => undefined,
  load: async () => [],
  ...overrides,
});

/** 检查点端口桩（记录 live 登记次数）。 */
const checkpointsOf = (overrides: Partial<CheckpointManagerPort> = {}): CheckpointManagerPort => ({
  registerLiveEvents: () => undefined,
  unregisterLiveEvents: () => undefined,
  ...overrides,
} as CheckpointManagerPort);

/** 造记录器（默认自带独立日志；需要与 open 的日志同源时显式传入）。 */
const recorderOf = (
  sessionId: string,
  events: EventPort = new SilentEventPort(),
  log: AppendOnlyEventLog = new AppendOnlyEventLog(),
): SessionRecorder => new SessionRecorder(log, events, sessionId);

test('会话运行时：cancel 无 sessionId 时清空全部在跑与全部预留', () => {
  const runtime = new AgentSessionRuntime(storageOf(), new SilentEventPort(), checkpointsOf());
  const release = runtime.reserve('s-reserved');
  try {
    runtime.open('s-running', recorderOf('s-running'), new AppendOnlyEventLog());
    assert.deepEqual(runtime.ids(), ['s-running']);
    assert.deepEqual(runtime.reservedIds(), ['s-reserved']);
    runtime.cancel();
    assert.deepEqual(runtime.ids(), ['s-running'], '取消不清登记（收尾才反登记）');
    assert.deepEqual(runtime.reservedIds(), ['s-reserved'], '取消不清预留');
  } finally {
    release();
  }
});

test('会话运行时：reserve 并发防御；open 后旧释放器按身份不误删', () => {
  const runtime = new AgentSessionRuntime(storageOf(), new SilentEventPort(), checkpointsOf());
  const release = runtime.reserve('s-1');
  assert.throws(() => runtime.reserve('s-1'), /已有回合在跑/u);
  runtime.open('s-1', recorderOf('s-1'), new AppendOnlyEventLog());
  assert.equal(runtime.has('s-1'), true);
  release();
  assert.equal(runtime.has('s-1'), true, '旧释放器不得删掉后来登记的回合');
});

test('会话运行时：eventsOf 在跑会话读内存事实源（不读盘）', async () => {
  const loads: string[] = [];
  const runtime = new AgentSessionRuntime(
    storageOf({ load: async (id) => { loads.push(id); return []; } }),
    new SilentEventPort(),
    checkpointsOf(),
  );
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf('s-live', new SilentEventPort(), log);
  runtime.open('s-live', recorder, log);
  recorder.system('一条在跑事件');
  const events = await runtime.eventsOf('s-live');
  assert.equal(events.length, 1);
  assert.deepEqual(loads, [], '在跑会话不得退化为读盘');
});

test('会话运行时：open 中 attachTurn 抛错 ⇒ 回滚 rewinder 与 live 登记后原样抛出', () => {
  const factory = new LiveSessionRewindRegistryFactory();
  const storage = storageOf();
  const live: string[] = [];
  const runtime = new AgentSessionRuntime(
    storage,
    new SilentEventPort(),
    checkpointsOf({
      registerLiveEvents: (id) => live.push(`on:${id}`),
      unregisterLiveEvents: (id) => live.push(`off:${id}`),
    }),
    factory,
  );
  const session = {
    attachTurn: () => {
      throw new Error('会话状态机拒绝登记');
    },
    detachTurn: () => undefined,
  };
  assert.throws(
    () => runtime.open('s-rollback', recorderOf('s-rollback'), new AppendOnlyEventLog(), session as never),
    /拒绝登记/u,
  );
  assert.deepEqual(live, ['on:s-rollback', 'off:s-rollback']);
  assert.equal(factory.forScope(storage).size(), 0);
  assert.equal(runtime.has('s-rollback'), false);
});

test('会话运行时：open 中 rewinder 登记抛错 ⇒ 仅回滚 live 登记', () => {
  const factory = new LiveSessionRewindRegistryFactory();
  const live: string[] = [];
  const storage = storageOf();
  const runtime = new AgentSessionRuntime(
    storage,
    new SilentEventPort(),
    checkpointsOf({
      registerLiveEvents: (id) => live.push(`on:${id}`),
      unregisterLiveEvents: (id) => live.push(`off:${id}`),
    }),
    factory,
  );
  const register = vi
    .spyOn(factory.forScope(storage), 'register')
    .mockImplementation(() => {
      throw new Error('登记表拒绝');
    });
  try {
    assert.throws(
      () => runtime.open('s-rewinder', recorderOf('s-rewinder'), new AppendOnlyEventLog()),
      /登记表拒绝/u,
    );
    assert.deepEqual(live, ['on:s-rewinder', 'off:s-rewinder']);
  } finally {
    register.mockRestore();
  }
});

test('会话运行时：内存回卷回调同时截断记录器、对齐压缩游标、强制持久化器重写', async () => {
  const saves: number[] = [];
  const runtime = new AgentSessionRuntime(
    storageOf({ save: async (_id, events) => { saves.push(events.length); } }),
    new SilentEventPort(),
    checkpointsOf(),
  );
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf('s-rewind', new SilentEventPort(), log);
  const opened = runtime.open('s-rewind', recorder, log);
  recorder.system('a');
  recorder.system('b');
  const rewindCompaction = vi.fn();
  opened.bindRunner({ rewindCompactionState: rewindCompaction } as never);
  await opened.entry.rewinder(0);
  assert.equal(log.size(), 0);
  assert.equal(rewindCompaction.mock.calls.length, 1);
  assert.deepEqual(saves, [], '截断到 0 条时无内容可写（不制造空快照）');
});

test('会话运行时：finish 原子追加后端损坏 ⇒ 如实报错且不覆盖历史', async () => {
  const runtime = new AgentSessionRuntime(
    storageOf({
      atomicAppend: true,
      append: async () => {
        throw new Error('前缀不符');
      },
    }),
    new SilentEventPort(),
    checkpointsOf(),
  );
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf('s-atomic', new SilentEventPort(), log);
  const opened = runtime.open('s-atomic', recorder, log);
  recorder.system('待落盘');
  const finish = await runtime.finish('s-atomic', opened.entry, log, opened.entry.persister);
  assert.match(String(finish.error), /前缀不符/u);
  assert.equal(finish.persistedAt, 0);
  assert.equal(runtime.has('s-atomic'), false);
});

test('会话运行时：finish 无未落盘 ⇒ 写旁路摘要；摘要/事件出口失败只告警', async () => {
  const summaries: string[] = [];
  const runtime = new AgentSessionRuntime(
    storageOf({ writeSummary: async (id) => { summaries.push(id); } }),
    new SilentEventPort(),
    checkpointsOf(),
  );
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf('s-summary', new SilentEventPort(), log);
  const opened = runtime.open('s-summary', recorder, log);
  recorder.system('x');
  const finish = await runtime.finish('s-summary', opened.entry, log, opened.entry.persister);
  assert.equal(finish.error, undefined);
  assert.deepEqual(summaries, ['s-summary']);

  const failing = new AgentSessionRuntime(
    storageOf({
      writeSummary: async () => {
        throw new Error('摘要盘满');
      },
    }),
    {
      emit: () => undefined,
      flush: async () => {
        throw new Error('flush 失败');
      },
    } as unknown as EventPort,
    checkpointsOf(),
  );
  const log2 = new AppendOnlyEventLog();
  const recorder2 = recorderOf('s-summary-2', new SilentEventPort(), log2);
  const opened2 = failing.open('s-summary-2', recorder2, log2);
  recorder2.system('y');
  const finish2 = await failing.finish('s-summary-2', opened2.entry, log2, opened2.entry.persister);
  assert.equal(finish2.error, undefined, '旁路写失败不是回合失败');
});

test('会话运行时：finish 全量保存失败 ⇒ 返回失败原因（不抛），登记仍反注销', async () => {
  const runtime = new AgentSessionRuntime(
    storageOf({
      save: async () => {
        throw new Error('全量盘满');
      },
    }),
    new SilentEventPort(),
    checkpointsOf(),
  );
  const log = new AppendOnlyEventLog();
  const recorder = recorderOf('s-save-fail', new SilentEventPort(), log);
  const opened = runtime.open('s-save-fail', recorder, log);
  recorder.system('待落盘');
  const finish = await runtime.finish('s-save-fail', opened.entry, log, opened.entry.persister);
  assert.match(String(finish.error), /全量盘满/u);
  assert.equal(runtime.has('s-save-fail'), false);
});

test('会话运行时：save 抛错 ⇒ 返回原因（fail-soft）', async () => {
  const runtime = new AgentSessionRuntime(
    storageOf({
      save: async () => {
        throw new Error('存储只读');
      },
    }),
    new SilentEventPort(),
    checkpointsOf(),
  );
  assert.match(String(await runtime.save('s-x', [eventOf('e1')])), /存储只读/u);
});

test('会话运行时：save 的 expectedCount+atomicAppend 走追加通道；普通路径走全量', async () => {
  const appended: number[] = [];
  const appendedRuntime = new AgentSessionRuntime(
    storageOf({
      atomicAppend: true,
      append: async (_id, _events, fromCount) => { appended.push(fromCount); },
    }),
    new SilentEventPort(),
    checkpointsOf(),
  );
  assert.equal(await appendedRuntime.save('s-a', [eventOf('e1')], 0), undefined);
  assert.deepEqual(appended, [0]);

  const saved: number[] = [];
  const plainRuntime = new AgentSessionRuntime(
    storageOf({ save: async (_id, events) => { saved.push(events.length); } }),
    new SilentEventPort(),
    checkpointsOf(),
  );
  assert.equal(await plainRuntime.save('s-b', [eventOf('e1'), eventOf('e2')]), undefined);
  assert.deepEqual(saved, [2]);
  assert.equal(await plainRuntime.save('s-c', [], 0), undefined, '非原子后端忽略 expectedCount 走全量');
});

test('回卷登记按存储和工厂隔离，旧回调重复注销不会删除替换后的登记', async () => {
  const factory = new LiveSessionRewindRegistryFactory();
  const storage = storageOf();
  const registry = factory.forScope(storage);
  const calls: number[] = [];
  const earlier = async (): Promise<void> => undefined;
  const current = async (size: number): Promise<void> => { calls.push(size); };
  registry.register('same', earlier);
  registry.register('same', current);
  registry.unregister('same', earlier);
  assert.equal(await factory.forScope(storageOf()).rewind('same', 3), false);
  assert.equal(await new LiveSessionRewindRegistryFactory().forScope(storage).rewind('same', 3), false);
  assert.equal(await factory.forScope(storage).rewind('same', 4), true);
  registry.unregister('same', current);
  registry.unregister('same', current);
  assert.equal(registry.size(), 0);
  assert.deepEqual(calls, [4]);
});
