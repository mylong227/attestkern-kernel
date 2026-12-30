import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { AttestKernel, JsonlStorage, PassthroughSandbox, type ToolCall, type ModelPort } from '../../src/index.ts';

const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), 'tool-replay-'));
  const calls: ToolCall[] = [];
  const approvals: string[] = [];
  onTestFinished(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const open = (batches: ToolCall[][], fail = false, onAccepted?: () => Promise<void>) => {
    const model: ModelPort = {
      name: 'controlled', generate: async () => batches.length ? { toolCalls: batches.shift()! } : { text: 'done' },
    };
    return AttestKernel.create({
      workspaceRoot: root, model, storage: new JsonlStorage(join(root, 'sessions')),
      approvals: { name: 'explicit', permitsEverything: false, decide: async request => {
        approvals.push(request.toolName);
        return request.toolName === 'deliver_probe' ? 'allow' : 'deny';
      } },
      sandbox: new PassthroughSandbox(), workbench: false, receipts: false, maxSteps: 5,
      config: {
        effectJournal: true,
        extraTools: [{
          definition: { name: 'deliver_probe', description: 'record dispatch',
            parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
          handler: async call => {
            calls.push(call);
            await onAccepted?.();
            if (fail) throw new Error('confirmation lost');
            return { callId: call.id, ok: true, output: 'confirmed once' };
          },
        }],
      },
    });
  };
  return { open, calls, approvals };
};

const action = (id: string, path = 'target'): ToolCall => ({ id, name: 'deliver_probe', arguments: { path } });

test('R31 同一调用重现只使用原有结果，重启后也不重复审批或执行；新身份可显式再做', async () => {
  const { open, calls, approvals } = await fixture();
  const kernel = await open([[action('one')], [action('one')]]);
  const first = await kernel.runTask('deliver once').finally(() => kernel.close());
  assert.equal(calls.length, 1);
  const approved = approvals.length;
  const next = await open([[action('one')]]);
  const restored = await next.resume(first.sessionId, 'continue').finally(() => next.close());
  assert.equal(calls.length, 1);
  assert.equal(approvals.length, approved);
  for (const type of ['tool_call', 'tool_result']) {
    assert.equal(restored.events.filter(event => event.type === type).length, 1);
  }
  const again = await open([[action('two')]]);
  await again.resume(first.sessionId, 'deliver once more').finally(() => again.close());
  assert.equal(calls.length, 2);
});

test('R31 接收后丢失确认，换 ID 重连也须先核对，旧终态不追改会话', async () => {
  const { open, calls } = await fixture();
  const kernel = await open([[action('original')]], true);
  const first = await kernel.runTask('deliver').finally(() => kernel.close());
  const id = first.sessionId;
  assert.equal(first.pendingEffects?.[0]?.callId, 'original');
  assert.equal(kernel.deliveryReport(first).deliverable, false);
  for (const retry of ['reconnect1', 'reconnect2']) {
    const restored = await open([[action(retry)]]);
    await assert.rejects(restored.resume(id, 'resume'), { code: 'CONFLICT' }).finally(() => restored.close());
  }
  assert.equal(calls.length, 1);
  const host = await open([]);
  try {
    const [pending] = host.agent.pendingEffects(id);
    assert.ok(pending?.digest);
    assert.equal(host.agent.effectStatus(id, 'original'), 'pending');
    assert.equal(host.agent.effectStatus(id, 'missing'), 'unknown');
    const decision = { callId: pending.callId, digest: pending.digest, outcome: 'succeeded' as const };
    await assert.rejects(host.agent.reconcileEffect(id, { ...decision, digest: 'mismatch' }), { code: 'CONFLICT' });
    const before = await host.agent.eventsOf(id);
    await host.agent.reconcileEffect(id, decision);
    assert.equal(host.agent.effectStatus(id, 'original'), 'succeeded');
    await assert.rejects(host.agent.reconcileEffect(id, decision), { code: 'CONFLICT' });
    assert.deepEqual(host.agent.pendingEffects(id), []);
    assert.deepEqual(await host.agent.eventsOf(id), before);
    assert.equal(before.filter(event => event.type === 'tool_result').length, 1);
  } finally { await host.close(); }
});

test('R31 落盘后并发恢复不能重发，核对失败结果可查，重复确认不覆盖原判定', async () => {
  const { open, calls } = await fixture();
  const first = await open([[action('original')]], true);
  const { sessionId } = await first.runTask('deliver').finally(() => first.close());
  const host = await open([[action('new-1')], [action('new-2')]]);
  try {
    const results = await Promise.allSettled([host.resume(sessionId, 'one'), host.resume(sessionId, 'two')]);
    assert.ok(results.every(result => result.status === 'rejected'
      && ['CONFLICT', 'SESSION_BUSY'].includes(String(result.reason.code))));
    assert.equal(calls.length, 1);
    const [entry] = host.agent.pendingEffects(sessionId);
    assert.ok(entry);
    await host.agent.reconcileEffect(sessionId, { ...entry, outcome: 'failed' });
    assert.equal(host.agent.effectStatus(sessionId, 'original'), 'failed');
    await assert.rejects(host.agent.reconcileEffect(sessionId, { ...entry, outcome: 'succeeded' }), { code: 'CONFLICT' });
    const events = await host.agent.eventsOf(sessionId);
    assert.equal(events.filter(item => item.type === 'tool_call').length, 1);
    assert.equal(events.filter(item => item.type === 'tool_result').length, 1);
  } finally { await host.close(); }
});

test('R31 执行器接收后取消，活动期拒绝补报，迟到成功只确认一次且恢复不重发', async () => {
  const { open, calls } = await fixture();
  const accepted = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const id = 'cancel-at-dispatch';
  const host = await open([[action('initial')]], false, () => {
    accepted.resolve();
    return reply.promise;
  });
  try {
    const running = host.runTask('deliver', undefined, undefined, id);
    await Promise.race([accepted.promise, running]);
    const [item] = host.agent.pendingEffects(id);
    assert.ok(item);
    const decision = { ...item, outcome: 'succeeded' as const };
    const peer = await open([]);
    try {
      await assert.rejects(peer.agent.reconcileEffect(id, decision), { code: 'SESSION_BUSY' });
      assert.equal(peer.agent.effectStatus(id, 'initial'), 'pending');
    } finally { await peer.close(); }
    await assert.rejects(host.agent.reconcileEffect(id, decision), { code: 'SESSION_BUSY' });
    host.cancel('user', id);
    const cancelled = assert.rejects(running, { name: 'CancelledError', reason: 'user' });
    reply.resolve();
    await cancelled;
    if (host.agent.effectStatus(id, 'initial') === 'pending') await host.agent.reconcileEffect(id, decision);
    assert.equal(host.agent.effectStatus(id, 'initial'), 'succeeded');
    await assert.rejects(host.agent.reconcileEffect(id, decision), { code: 'CONFLICT' });
    const result = await host.resume(id, 'check status');
    assert.equal(calls.length, 1);
    assert.equal(result.events.filter(item => item.type === 'tool_call').length, 1);
    assert.equal(result.events.filter(item => item.type === 'tool_result').length, 1);
  } finally { reply.resolve(); await host.close(); }
});

test('R31 同批重复 ID 或旧身份与新参数冲突，派发前拒绝', async () => {
  const { open, calls } = await fixture();
  const duplicated = await open([[action('one'), action('one', 'other')]]);
  await assert.rejects(duplicated.runTask('deliver'), { code: 'CONFLICT' }).finally(() => duplicated.close());
  assert.equal(calls.length, 0);
  const kernel = await open([[action('first')], [action('first', 'other')]]);
  await assert.rejects(kernel.runTask('deliver'), { code: 'CONFLICT' }).finally(() => kernel.close());
  assert.equal(calls.length, 1);
});

test('R31 同批首项确认丢失，后项换编号不能绕过核对', async () => {
  const { open, calls } = await fixture();
  const kernel = await open([[action('first'), action('second')]], true);
  const result = await kernel.runTask('deliver once').finally(() => kernel.close());
  assert.deepEqual(calls.map(call => call.id), ['first']);
  assert.equal(result.events.filter(event => event.type === 'tool_call').length, 2);
  assert.equal(result.events.filter(event => event.type === 'tool_result').length, 2);
});
