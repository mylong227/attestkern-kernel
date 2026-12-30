import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  AttestKernel, JsonlStorage, PassthroughSandbox, type ApprovalPort, type ModelPort, type ToolCall,
} from '../../src/index.ts';

let root: string;
const kernels = new Set<AttestKernel>();
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'session-continuity-'));
  vi.stubEnv('ATTESTKERN_HOME', join(root, 'home'));
});
afterEach(async () => {
  vi.useRealTimers();
  for (const kernel of kernels) await kernel.close();
  kernels.clear();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

const request = { toolCalls: [{ id: 'probe', name: 'observe_probe', arguments: { input: 'original' } }] };
const open = async (generate: ModelPort['generate'], options: {
  decide?: ApprovalPort['decide'];
  complete?: NonNullable<ApprovalPort['complete']>;
  compact?: boolean;
  journal?: boolean;
  execute?: (call: ToolCall) => Promise<void>;
} = {}) => {
  const kernel = await AttestKernel.create({
    workspaceRoot: root, storage: new JsonlStorage(join(root, 'sessions')),
    model: { name: 'controlled', generate },
    approvals: {
      name: 'host', permitsEverything: false, decide: options.decide ?? (async () => 'allow'),
      ...(options.complete && { complete: options.complete }),
    },
    sandbox: new PassthroughSandbox(), workbench: false, receipts: false, telemetry: false, maxSteps: 4,
    config: {
      approvalSuspend: true,
      effectJournal: options.journal ?? true,
      ...(options.compact && { compactionMaxTokens: 2_000, compactionKeepRecent: 2 }),
      extraTools: [{
        definition: {
          name: 'observe_probe', description: '记录执行次数',
          parameters: { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] },
        },
        handler: async call => {
          await options.execute?.(call);
          return { callId: call.id, ok: true, output: 'executed' };
        },
      }],
    },
  });
  kernels.add(kernel);
  return kernel;
};

test.each([true, false])('R16-1/2/4 发送前、工具在途、结果落盘后，多次读取不重发工作，副作用日志 %s', async journal => {
  const dispatch = Promise.withResolvers<void>();
  const executing = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const generate = vi.fn<ModelPort['generate']>().mockResolvedValue({ text: 'finished' })
    .mockImplementationOnce(async () => { started.resolve(); await dispatch.promise; return request; });
  const execute = vi.fn(async () => { executing.resolve(); await finish.promise; });
  const kernel = await open(generate, { execute, journal });
  const run = kernel.runTask('保留输入', undefined, undefined, 's');
  try {
    await started.promise;
    const ready = await kernel.sessionView('s');
    assert.equal(ready.recovery, 'none');
    assert.equal(ready.pending.length, 0);
    assert.match(JSON.stringify(ready.events), /保留输入/u);
    assert.equal(generate.mock.calls.length, 1);
    expect(execute).not.toHaveBeenCalled();
    dispatch.resolve();
    await executing.promise;
    const [first, second] = await Promise.all([kernel.sessionView('s'), kernel.sessionView('s')]);
    assert.equal(first.pending.length, 1);
    expect(first.pending[0]).toMatchObject({ callId: 'probe', toolName: 'observe_probe' });
    assert.equal(first.pending[0]!.status, 'in-flight');
    assert.deepEqual(second, first);
    assert.equal(first.events.filter(event => event.type === 'tool_call').length, 0);
    assert.equal(first.events.filter(event => event.type === 'tool_result').length, 0);
  } finally {
    dispatch.resolve();
    finish.resolve();
    await run;
  }
  for (const view of await Promise.all([kernel.sessionView('s'), kernel.sessionView('s')])) {
    assert.deepEqual(view.pending, []);
    assert.equal(view.events.filter(event => event.type === 'tool_call').length, 1);
    assert.equal(view.events.filter(event => event.type === 'tool_result').length, 1);
    assert.equal(view.head?.eventId, view.events.at(-1)?.id);
    assert.deepEqual(view.events, await kernel.agent.eventsOf('s'));
  }
  expect(generate).toHaveBeenCalledTimes(2);
  expect(execute).toHaveBeenCalledTimes(1);
});

test('R16-3/R19-5 重启后只允许原会话消费一次审批，观察和分叉均不继承执行权', async () => {
  const decide = vi.fn<ApprovalPort['decide']>().mockImplementation(() => new Promise(() => {}));
  const complete = vi.fn<NonNullable<ApprovalPort['complete']>>().mockResolvedValue(undefined);
  const execute = vi.fn(async () => {});
  const first = await open(vi.fn<ModelPort['generate']>().mockResolvedValue(request).mockResolvedValueOnce({ text: 'ok' }), { decide });
  const { sessionId } = await first.runTask('原约束');
  const [point] = await first.forkPoints(sessionId);
  assert.ok(point);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const turn = first.resume(sessionId, '审批');
  await vi.waitFor(() => expect(decide).toHaveBeenCalled(), { timeout: 5_000 });
  await vi.runOnlyPendingTimersAsync();
  const interrupted = await turn;
  vi.useRealTimers();
  assert.equal(interrupted.interrupted, true);
  const { requestId, resumeToken } = interrupted.pendingRequests![0]!;
  await first.close();
  kernels.delete(first);
  const kernel = await open(async () => ({ text: 'done' }), { execute, complete });
  const view = await kernel.sessionView(sessionId);
  expect(view.pending).toMatchObject([{ status: 'waiting', requestId, callId: requestId }]);
  assert.equal(JSON.stringify(view).includes(resumeToken), false);
  assert.equal(JSON.stringify(view).includes('resumeToken'), false);
  const points = await kernel.forkPoints(sessionId);
  assert.deepEqual(points, [point]);
  const child = await kernel.forkAt(sessionId, point);
  const commands = [{ requestId, resumeToken, action: 'approve' as const }];
  await assert.rejects(kernel.resumeSuspended(child.sessionId, commands));
  assert.deepEqual((await kernel.sessionView(child.sessionId)).pending, []);
  assert.equal((await kernel.sessionView(sessionId)).pending.length, 1);
  expect(execute).not.toHaveBeenCalled();
  const answers = await Promise.allSettled([kernel.resumeSuspended(sessionId, commands), kernel.resumeSuspended(sessionId, commands)]);
  assert.deepEqual(answers.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  expect(complete).toHaveBeenCalledTimes(1);
  expect(execute).toHaveBeenCalledTimes(1);
  const resolved = await kernel.sessionView(sessionId);
  assert.equal(resolved.events.filter(event => event.type === 'turn_resumed').length, 1);
  assert.deepEqual(resolved.pending, []);
  assert.equal(JSON.stringify(resolved).includes(resumeToken), false);
});

test('R19-1/2/3 早期完整回合可独立分叉，后续压缩、重启和父历史变更不污染子会话', async () => {
  const execute = vi.fn(async () => {});
  const generate = vi.fn<ModelPort['generate']>().mockResolvedValue({ text: 'done' }).mockResolvedValueOnce(request);
  const first = await open(generate, { compact: true, execute });
  const store = new JsonlStorage(join(root, 'sessions'));
  const { sessionId } = await first.runTask('必须保留约束 42731');
  const original = await store.load(sessionId);
  const [point] = await first.forkPoints(sessionId);
  assert.ok(point);
  assert.equal(original.find(e => e.seq === point.seq)?.id, point.eventId);
  const file = join(root, 'user.txt');
  writeFileSync(file, 'user change');
  const initial = await first.forkAt(sessionId, point);
  expect(generate).toHaveBeenCalledTimes(2);
  expect(execute).toHaveBeenCalledTimes(1);
  assert.deepEqual(await store.load(sessionId), original);
  assert.equal(readFileSync(file, 'utf8'), 'user change');
  assert.notEqual(initial.sessionId, sessionId);
  assert.equal(initial.sourceSessionId, sessionId);
  assert.deepEqual(initial.point, point);
  assert.equal(initial.filesRestored, false);
  assert.equal(initial.verification, 'stale');
  const call = original.find(e => e.type === 'tool_call')!;
  const ids = await store.listSessions();
  for (const invalid of [
    { ...point, eventId: 'different' }, { ...point, prefixDigest: '0'.repeat(64) },
    { ...point, seq: -1 }, { ...point, seq: call.seq!, eventId: call.id },
  ]) {
    await assert.rejects(first.forkAt(sessionId, invalid));
  }
  assert.deepEqual(await store.listSessions(), ids);
  for (let i = 0; i < 3; i++) {
    generate.mockResolvedValueOnce({
      toolCalls: [{ id: 'large-' + i, name: 'observe_probe', arguments: { input: '后续内容'.repeat(600) } }],
    });
  }
  await first.resume(sessionId, 'later-private-input');
  const compacted = await store.load(sessionId);
  assert.match(JSON.stringify(compacted), /ATTESTKERN_COMPACTION_V1/u);
  assert.deepEqual((await first.forkPoints(sessionId))[0], point);
  const after = await first.forkAt(sessionId, point);
  await first.close();
  kernels.delete(first);
  const model = vi.fn<ModelPort['generate']>().mockResolvedValue({ text: 'continued' });
  const reopened = await open(model, { execute });
  const restarted = await reopened.forkAt(sessionId, point);
  expect(model).not.toHaveBeenCalled();
  assert.deepEqual(await store.load(sessionId), compacted);
  const before = await store.load(initial.sessionId);
  for (const branch of [initial, after, restarted]) {
    const events = await store.load(branch.sessionId);
    assert.equal(events.every(event => event.sessionId === branch.sessionId), true);
    assert.equal(events.at(-1)?.type, 'session_meta');
    expect(events.at(-1)?.payload).toMatchObject({ kind: 'history_fork', point, sourceSessionId: sessionId });
    assert.equal(events.filter(event => event.type === 'tool_call').length, 1);
    assert.equal(events.filter(event => event.type === 'tool_result').length, 1);
    assert.equal(events.some(event => event.type === 'turn_verification' || event.type === 'audit'), false);
    assert.doesNotMatch(JSON.stringify(events), /later-private-input|后续内容/u);
    const comparable = (rows: typeof events) => rows.slice(0, -1).map(event => [event.type, event.payload]);
    assert.deepEqual(comparable(events), comparable(before));
  }
  await reopened.resume(restarted.sessionId, 'continue');
  const messages = JSON.stringify(model.mock.calls[0]![0].messages);
  assert.match(messages, /42731/u);
  assert.doesNotMatch(messages, /later-private-input/u);
  assert.equal(readFileSync(file, 'utf8'), 'user change');
  assert.deepEqual(await store.load(sessionId), compacted);
  const branches = await store.listSessions();
  await store.save(sessionId, original.slice(0, 1));
  await assert.rejects(reopened.forkAt(sessionId, point));
  await store.save(sessionId, original.map(event => event.type === 'user' ? { ...event, payload: { content: 'changed' } } : event));
  await assert.rejects(reopened.forkAt(sessionId, point));
  assert.deepEqual(await store.listSessions(), branches);
  assert.deepEqual(await store.load(initial.sessionId), before);
});

test('R19-2 父会话已开始回卷时按旧锚点分叉失败，不能残留可续跑的子会话', async () => {
  const kernel = await open(async () => ({ text: 'done' }));
  const { sessionId } = await kernel.runTask('first');
  const [point] = await kernel.forkPoints(sessionId);
  assert.ok(point);
  const storage = new JsonlStorage(join(root, 'sessions'));
  const original = await storage.load(sessionId);
  const ids = await storage.listSessions();
  const started = Promise.withResolvers<void>();
  const unlock = Promise.withResolvers<void>();
  const rewind = storage.withSessionLock(sessionId, async () => {
    started.resolve();
    await unlock.promise;
    await storage.save(sessionId, original.slice(0, 1));
  });
  await started.promise;
  const result = kernel.forkAt(sessionId, point);
  unlock.resolve();
  await Promise.all([rewind, assert.rejects(result)]);
  assert.deepEqual(await storage.listSessions(), ids);
});

test('R19 历史分支再调用原 fork 仍然独立执行，预算归属保持在根会话', async () => {
  const model = vi.fn<ModelPort['generate']>().mockResolvedValue({ text: 'ok' });
  const kernel = await open(model);
  const { sessionId } = await kernel.runTask('original');
  const [point] = await kernel.forkPoints(sessionId);
  assert.ok(point);
  const child = await kernel.forkAt(sessionId, point);
  const executed = await kernel.fork(child.sessionId, 'execute here');
  expect(model).toHaveBeenCalledTimes(2);
  assert.notEqual(executed.sessionId, child.sessionId);
  assert.match(JSON.stringify(executed.events), /execute here/u);
  const [nextPoint] = await kernel.forkPoints(executed.sessionId);
  assert.ok(nextPoint);
  const next = await kernel.forkAt(executed.sessionId, nextPoint);
  assert.equal(next.budgetOwner, sessionId);
  await assert.rejects(kernel.runTask('invalid root', undefined, undefined, 'history_fork_spoofed'));
});

test('R16-2 一批调用中先完成的工具在批次提交前仍可查，提交后只有一个结果', async () => {
  const last = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const calls = ['first', 'second'].map(id => ({ id, name: 'observe_probe', arguments: { input: id } }));
  const generate = vi.fn<ModelPort['generate']>().mockResolvedValue({ text: 'done' }).mockResolvedValueOnce({ toolCalls: calls });
  const execute = vi.fn(async (call: ToolCall) => {
    if (call.id === 'second') { last.resolve(); await finish.promise; }
  });
  const kernel = await open(generate, { execute, journal: false });
  const task = kernel.runTask('batch', undefined, undefined, 's');
  try {
    await last.promise;
    const view = await kernel.sessionView('s');
    assert.equal(view.active, true);
    assert.deepEqual(view.pending.map(item => item.callId).sort(), ['first', 'second']);
    assert.equal(view.events.some(event => event.type === 'tool_result'), false);
  } finally {
    finish.resolve();
    await task;
  }
  const done = await kernel.sessionView('s');
  assert.equal(done.active, false);
  assert.deepEqual(done.pending, []);
  assert.equal(done.events.filter(event => event.type === 'tool_result').length, 2);
  expect(execute).toHaveBeenCalledTimes(2);
});

test('R19-2 老宿主无法原子追加时禁止把历史分支再次分叉执行，模型不接到请求', async () => {
  const model = vi.fn<ModelPort['generate']>().mockResolvedValue({ text: 'done' });
  const kernel = await open(model);
  const { sessionId } = await kernel.runTask('original');
  const [point] = await kernel.forkPoints(sessionId);
  assert.ok(point);
  const child = await kernel.forkAt(sessionId, point);
  const source = new JsonlStorage(join(root, 'sessions'));
  const ids = await source.listSessions();
  const legacy = await AttestKernel.create({
    workspaceRoot: root, storage: {
      name: 'legacy', load: source.load.bind(source), save: source.save.bind(source),
      withSessionLock: source.withSessionLock.bind(source),
    },
    model: { name: 'unused', generate: model }, workbench: false, telemetry: false, receipts: false,
  });
  kernels.add(legacy);
  await assert.rejects(legacy.fork(child.sessionId, 'do not run'), { code: 'NOT_CONFIGURED' });
  assert.deepEqual(await source.listSessions(), ids);
  expect(model).toHaveBeenCalledTimes(1);
});
