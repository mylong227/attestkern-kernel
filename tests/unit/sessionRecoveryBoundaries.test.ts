import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'vitest';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { SessionView } from '../../src/contracts/ports/runtime/agent/sessionView.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { SelfVerifyPolicy } from '../../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts';
import { VerificationBudget } from '../../src/kernel/adapters/tool/verify/verificationBudget.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AgentSessionRuntime } from '../../src/kernel/core/agentSessionRuntime.ts';
import { AgentAcpSession } from '../../src/protocols/acp/agentAcpSession.ts';
import type { AgentPort } from '../../src/contracts/ports/runtime/agent/agentPort.ts';
import { SessionFork } from '../../src/kernel/core/session/sessionFork.ts';
import { SteeringQueue } from '../../src/kernel/core/steering/steeringQueue.ts';

const row = (seq: number, type: SessionEvent['type'], payload: SessionEvent['payload']): SessionEvent => ({
  sessionId: 'source', seq, type, payload, id: 'e-' + seq, timestamp: '2026-12-30T00:00:00.000Z',
});
const user = row(1, 'user', { content: 'preserve me' });
const end = (seq: number) => row(seq, 'turn_verification', {
  schemaVersion: 1, phase: 'returned', stopReason: 'converged', verification: { revision: 'baseline' },
});
const identity = { sessionId: 'target', eventId: 'lineage' };

test('R19-2 源身份必须唯一连续，回合不能停在单边调用、挂起请求或超步退出', () => {
  for (const invalid of [
    [user, user], [user, end(3)], [user, { ...end(2), sessionId: 'other' }],
    [user, { ...end(2), id: '' }], [user, end(2.5)], [{ ...user, seq: -2 }, end(-1)],
  ]) assert.throws(() => new SessionFork('source', invalid));
  assert.equal(new SessionFork('source', [row(0, 'user', user.payload), end(1)]).points().length, 1);
  const { seq: _seq, ...legacy } = end(2);
  for (const unsafe of [
    [{ ...user, seq: Number.MAX_SAFE_INTEGER - 1 }, end(Number.MAX_SAFE_INTEGER)],
    [user, legacy], [end(1)], [user, row(2, 'assistant', { content: 'text' })],
    [user, row(2, 'tool_call', { callId: 'open', name: 'test', args: {} }), end(3)],
    [user, row(2, 'tool_result', { callId: 'missing', ok: true }), end(3)],
    [user, row(2, 'turn_verification', { schemaVersion: 1, phase: 'returned', stopReason: 'max_steps' })],
    [user, row(2, 'turn_verification', { schemaVersion: 1, phase: 'returned', changes: [] })],
    [user, row(2, 'turn_interrupted', { pendingRequests: [{ requestId: 'r', kind: 'approval' }] }), end(3)],
    [user, row(2, 'turn_interrupted', { pendingRequests: [{ requestId: 'r', resumeToken: 'token' }] }), end(3)],
  ]) {
    const history = new SessionFork('source', unsafe);
    assert.deepEqual(history.points(), [], JSON.stringify(unsafe));
    assert.throws(() => history.branch({ seq: 2, eventId: 'e-2', prefixDigest: '' }, identity));
  }
});

test('R19-1 分叉比较工作区版本，来源只留回顾引用，拒绝身份复用', () => {
  const history = new SessionFork('source', [
    user, row(2, 'system', { content: 'ATTESTKERN_COMPACTION_V1 old-summary' }),
    row(3, 'system', { content: 'constraint' }), row(4, 'effect', { private: 'unsafe-effect' }),
    row(5, 'turn_diff', { patch: 'unsafe-diff' }), row(6, 'calibration_units', { units: 'unsafe-units' }), end(7),
  ]);
  const [point] = history.points();
  assert.ok(point);
  assert.throws(() => history.branch(point, { ...identity, sessionId: 'source' }));
  assert.throws(() => history.branch(point, { ...identity, eventId: 'e-1' }));
  assert.equal(history.branch(point, identity).result.workspace, 'unknown');
  assert.equal(history.branch(point, identity, 'baseline').result.workspace, 'same');
  const branch = history.branch(point, identity, 'new');
  assert.equal(branch.result.workspace, 'different');
  const text = JSON.stringify(branch.events);
  assert.match(text, /constraint/u);
  assert.doesNotMatch(text, /unsafe-|old-summary/u);
});

test('R16-2/3 挂起事件只保留有类型的引用，活动调用、存档未决副作用不重复展示', () => {
  const events = [
    row(1, 'system', null), row(2, 'tool_call', { callId: 'uncertain' }),
    row(3, 'turn_interrupted', { reason: 'approval', pendingRequests: [
      null, {}, 'bad', { requestId: 12 }, { requestId: 'wait', resumeToken: 'secret' },
    ] }),
    row(4, 'turn_interrupted', null), row(5, 'turn_interrupted', { pendingRequests: 'secret' }),
  ];
  const effects = [{ callId: 'uncertain', tool: 'ignored' }, { callId: 'effect', tool: 'write' }];
  const view = new SessionView('source', events, { effects, recovery: 'deferred' });
  assert.deepEqual(view.pending, [
    { callId: 'uncertain', status: 'unresolved' },
    { callId: 'wait', requestId: 'wait', status: 'waiting' },
    { callId: 'effect', toolName: 'write', status: 'unresolved' },
  ]);
  assert.doesNotMatch(JSON.stringify(view), /secret/u);
  assert.equal(view.recovery, 'deferred');
  const live = new SessionView('source', [...events, row(6, 'turn_resumed', { requestId: 'wait' })], { active: true });
  assert.deepEqual(live.pending, [{ callId: 'uncertain', status: 'in-flight' }]);
});

test('R19-4 接受单独图片和内嵌附件时复制内容，取消后拒绝新投递', async () => {
  const queue = new SteeringQueue();
  const controller = new AbortController();
  queue.begin('s', 't', controller.signal);
  const request = { turnId: 't', text: '', messageId: 'image', images: [{ data: 'QUJD', mediaType: 'image/png' }] };
  const receipt = queue.submit('s', request);
  assert.equal(receipt.status, 'queued');
  request.images[0]!.data = 'changed';
  const image = queue.take('s');
  assert.equal(image?.images?.[0]?.data, 'QUJD');
  image?.receipt?.recorded();
  assert.deepEqual(await receipt.completion, { status: 'unknown' });
  const file = queue.submit('s', {
    turnId: 't', messageId: 'file', text: '', files: [{ name: 'a.txt', mediaType: 'text/plain', data: 'QUJD' }],
  });
  assert.equal(file.status, 'queued');
  controller.abort();
  assert.equal(queue.activeTurnId('s'), undefined);
  assert.equal(queue.submit('s', request).status, 'ended');
  assert.equal(queue.clear('s'), 1);
  assert.equal((await file.completion).status, 'cancelled');
});

test('R19-1 嵌套分支读取根会话当前额度，各自持有自己的验证尝试', async () => {
  const storage = new MemoryStorage();
  const parent = new SessionFork('source', [user, end(2)]);
  const child = parent.branch(parent.points()[0]!, { sessionId: 'history_fork_child', eventId: 'branch' });
  const id = child.result.sessionId;
  const childHistory = [...child.events, ...[row(4, 'user', { content: 'next' }), end(5)].map(e => ({ ...e, sessionId: id }))];
  await storage.save(id, childHistory);
  const source = new SessionFork(id, childHistory);
  const next = source.branch(source.points().at(-1)!, { sessionId: 'history_fork_nested', eventId: 'nested' });
  assert.equal(next.result.budgetOwner, 'source');
  await storage.save(next.result.sessionId, next.events);
  const policy = { command: 'check', maxRunsPerSession: 2, cooldownMs: 0 };
  const ledger = new VerificationBudget(Date.now, storage);
  const request = (owner: string) => ({ owner, actor: owner, root: 'repo' });
  const original = await ledger.claim(request('source'), policy);
  assert.equal(original.runs, 1);
  const branch = await ledger.claim(request(id), policy);
  assert.equal(branch.runs, 2);
  assert.ok(branch.attemptId);
  assert.equal((await ledger.pending('source'))[0]?.attemptId, original.attemptId);
  assert.equal((await ledger.pending(id))[0]?.attemptId, branch.attemptId);
  const reopened = new VerificationBudget(Date.now, storage);
  const [attempt] = await reopened.pending('source');
  assert.ok(attempt?.attemptId);
  for (const other of [id, next.result.sessionId]) {
    assert.deepEqual(await reopened.pending(other, 'source'), []);
    await assert.rejects(reopened.reconcile(other, {
      actor: 'source', run: attempt.run, attemptId: attempt.attemptId,
      targetId: attempt.targetId, disposition: 'ended-unverified',
    }));
  }
  assert.deepEqual(await reopened.pending('source'), [attempt]);
  assert.equal((await reopened.claim(request(next.result.sessionId), policy)).reason, 'budget-exhausted');
  await reopened.settle(request(id), branch.runs, {
    schemaVersion: 1, state: 'failed', source: 'turn-end', reason: 'command-failed', attemptId: branch.attemptId,
  });
  assert.equal(await reopened.priorIssue(id), 'previous-failure');
  assert.equal(await reopened.priorIssue('source'), 'pending-verification');
  assert.equal(await reopened.priorIssue(next.result.sessionId), undefined);
  assert.equal((await reopened.claim(request('source'), policy)).reason, 'budget-exhausted');
});

test('R19-1 缺失、重复或循环的分支来源不能新开额度', async () => {
  const id = 'history_fork_damaged';
  const storage = new MemoryStorage();
  const ledger = new VerificationBudget(Date.now, storage);
  const marker = (seq: number, budgetOwner: string) => ({
    ...row(seq, 'session_meta', { kind: 'history_fork', sessionId: id, budgetOwner, organization: { source: 'local' } }), sessionId: id,
  });
  for (const bad of [[], [marker(1, '')], [marker(1, id)], [marker(1, 'a'), marker(2, 'b')]]) {
    await storage.save(id, bad);
    const request = await ledger.claim({ owner: id, actor: id, root: 'repo' }, {
      command: 'check', cooldownMs: 0, maxRunsPerSession: 2,
    });
    assert.equal(request.reason, 'budget-unavailable');
    await assert.rejects(ledger.pending(id));
    assert.throws(() => SessionFork.forExecution(bad, id, 'other'), { code: 'CONFLICT' });
  }
  const missing = new SessionFork(id, [user, end(2)].map(event => ({ ...event, sessionId: id })));
  assert.throws(() => missing.branch(missing.points()[0]!, identity));
});

test('R19-2 不支持互斥、原子创建或历史读取中出现恢复日志时不能创建半成品', async () => {
  const events = [user, end(2)];
  const [point] = new SessionFork('source', events).points();
  assert.ok(point);
  const storage = new MemoryStorage();
  let pending = false;
  const unavailable = async (): Promise<never> => assert.fail('不应触发写入');
  const checkpoints = { pendingRecovery: () => pending, snapshot: unavailable, rollback: unavailable };
  const limited = { name: 'limited', save: unavailable, load: async () => events };
  const sink = new SilentEventPort();
  const noLock = new AgentSessionRuntime(limited, sink, checkpoints);
  await assert.rejects(noLock.forkPoints('source'), { code: 'NOT_CONFIGURED' });
  const withSessionLock = storage.withSessionLock.bind(storage);
  const noAppend = new AgentSessionRuntime({ ...limited, withSessionLock }, sink, checkpoints);
  await assert.rejects(noAppend.forkAt('source', point, identity), { code: 'NOT_CONFIGURED' });
  const changing = new AgentSessionRuntime({
    ...limited, withSessionLock, load: async () => { pending = true; return events; },
  }, sink, checkpoints);
  await assert.rejects(changing.forkAt('source', point, identity), { code: 'CONFLICT' });
  await assert.rejects(changing.loadHistory('source'), { code: 'CONFLICT' });
  assert.deepEqual(changing.reservedIds(), []);
  assert.deepEqual(await storage.listSessions(), []);
});

test('R16 ACP 加载优先采用公开视图，保留旧端口兼容性，不能将恢复中会话当作正常历史', async () => {
  const interrupted = row(2, 'turn_interrupted', {
    pendingRequests: [{ requestId: 'request', resumeToken: 'secret' }],
  });
  const events = [user, interrupted];
  const denied = async (): Promise<never> => assert.fail('加载历史不应发起执行或广播');
  const host: AgentPort = {
    runTask: denied, resume: denied, resumeSuspended: denied, fork: denied, replay: denied,
    eventsOf: async () => events, cancelCurrentRun: () => assert.fail('不应取消'),
  };
  const legacy = await new AgentAcpSession(host, 'source').load();
  assert.doesNotMatch(JSON.stringify(legacy), /secret/u);
  const current = new AgentAcpSession({
    ...host, eventsOf: denied, sessionView: async () => new SessionView('source', events),
  }, 'source');
  assert.deepEqual(await current.load(), legacy);
  const deferred = new AgentAcpSession({
    ...host, sessionView: async () => new SessionView('source', events, { recovery: 'deferred' }),
  }, 'source');
  await assert.rejects(deferred.load(), { code: 'CONFLICT' });
});

test('R19-4 回合内已消费编号不能被淘汰重放，旧队列和新收据共用待处理容量', async () => {
  const queue = new SteeringQueue();
  const signal = new AbortController().signal;
  const request = (messageId: string) => ({ turnId: 't', text: 'same', messageId });
  queue.begin('s', 't', signal);
  for (let i = 0; i < 64; i++) {
    const receipt = queue.submit('s', request(String(i)));
    assert.equal(receipt.status, 'queued');
    queue.take('s')!.receipt!.recorded(row(i + 1, 'user', { content: 'same' }));
    assert.equal((await receipt.completion).seq, i + 1);
  }
  assert.equal(queue.submit('s', request('65')).status, 'full');
  assert.equal((await queue.submit('s', request('0')).completion).seq, 1);
  assert.equal(queue.size('s'), 0);
  queue.clear('s');
  queue.begin('s', 't', signal);
  for (let i = 0; i < 64; i++) assert.equal(queue.enqueue('s', 'old-' + i), true);
  assert.equal(queue.submit('s', request('new')).status, 'full');
  queue.clear('s');
  queue.begin('s', 't', signal);
  const image = queue.submit('s', { ...request('link'), images: [{ url: 'https://example.invalid/photo.png' }] });
  assert.equal(image.status, 'queued');
  assert.equal(queue.clear('s'), 1);
  assert.equal((await image.completion).status, 'ended');
});

test('R19-1 旧预算行没有 owner 时只允许根会话结算，子分支仍要扣除根会话的用量', async () => {
  const storage = new MemoryStorage();
  const source = new SessionFork('source', [user, end(2)]);
  const child = source.branch(source.points()[0]!, { sessionId: 'history_fork_child', eventId: 'branch' });
  await storage.save(child.result.sessionId, child.events);
  const policy = SelfVerifyPolicy.from({ command: 'check', maxRunsPerSession: 2, cooldownMs: 50 });
  let now = 100;
  const ledger = new VerificationBudget(() => now, storage);
  const key = 'verification_budget:' + createHash('sha256').update('source').digest('hex');
  const result = await ledger.claim({ owner: 'source', actor: 'source', root: 'repo' }, policy);
  assert.ok(result.attemptId);
  const [event] = await storage.load(key);
  assert.ok(event && event.payload && typeof event.payload === 'object' && 'owner' in event.payload);
  const { owner: _owner, ...legacy } = event.payload;
  await storage.save(key, [{ ...event, payload: legacy }]);
  const [attempt] = await ledger.pending('source');
  assert.equal(attempt?.attemptId, result.attemptId);
  assert.ok(attempt);
  assert.deepEqual(await ledger.pending(child.result.sessionId, 'source'), []);
  const decision = {
    run: attempt.run, actor: 'source', targetId: attempt.targetId, attemptId: result.attemptId,
    disposition: 'confirmed-failed' as const,
  };
  await assert.rejects(ledger.reconcile(child.result.sessionId, decision), { code: 'CONFLICT' });
  await ledger.reconcile('source', decision);
  assert.equal(await ledger.priorIssue('source'), 'previous-failure');
  assert.equal(await ledger.priorIssue(child.result.sessionId), undefined);
  assert.equal(await ledger.permitsPlan(child.result.sessionId, 1, policy), false);
  now += policy.cooldownMs;
  assert.equal(await ledger.permitsPlan('source', [{ root: 'repo', command: 'other' }], policy), false);
  assert.equal(await ledger.permitsPlan('source', [{ root: 'repo', command: policy.command }], policy), true);
  assert.equal(await ledger.permitsPlan(child.result.sessionId, 1, policy), true);
  assert.equal(await ledger.permitsPlan(child.result.sessionId, 2, policy), false);
});
