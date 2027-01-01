import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { AttestKernel } from '@attestkern/kernel';

const legacyInput: NonNullable<Parameters<typeof AttestKernel.create>[0]> = { maxSteps: 4 };
const legacy: Awaited<ReturnType<typeof AttestKernel.create>> = await AttestKernel.create(legacyInput);
try {
  assert.equal(legacy.config.maxSteps, 4);
  assert.ok(legacy.agent);
  assert.equal((await legacy.resume('legacy-empty', '首次输入')).sessionId, 'legacy-empty');
} finally {
  await legacy.close();
}

const kernel = await AttestKernel.create('mock');
const other = await AttestKernel.create('mock', { workspaceRoot: process.cwd(), maxSteps: 4 });
try {
  const names = ['cancel', 'capabilities', 'close', 'resume', 'resumeSuspended', 'runTask', 'session'] as const;
  const declared: Record<keyof typeof kernel, true> = {
    runTask: true, resume: true, resumeSuspended: true, cancel: true, capabilities: true, close: true, session: true,
  };
  assert.deepEqual(Object.keys(declared).sort(), names);
  assert.deepEqual(Reflect.ownKeys(kernel).sort(), names);
  assert.equal(Object.getPrototypeOf(kernel), Object.prototype);
  assert.ok(Object.isFrozen(kernel));
  // 会话业务组随实例交付：类型上可推导出各操作，运行时是冻结的窄投影。
  const sessionOperations = ['classify', 'fork', 'forkPoints', 'preview', 'restore', 'steer', 'view'] as const;
  type SessionKeys = keyof typeof kernel.session;
  const sessionKeys: SessionKeys[] = ['classify', 'fork', 'forkPoints', 'preview', 'restore', 'steer', 'view'];
  assert.deepEqual(Reflect.ownKeys(kernel.session).sort(), sessionKeys);
  assert.ok(Object.isFrozen(kernel.session));
  assert.deepEqual([...sessionOperations].sort(), sessionKeys);
  assert.equal(kernel.capabilities().readiness?.model, 'mock');
  assert.throws(() => Reflect.apply(kernel.cancel, kernel, []), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => kernel.cancel('   '), { code: 'INVALID_ARGUMENT' });
  const { runTask, resume } = kernel;
  await assert.rejects(runTask('空编号', { sessionId: ' ' }), { code: 'INVALID_ARGUMENT' });
  const first = await runTask('你好', { sessionId: 'first' });
  assert.equal(first.sessionId, 'first');
  assert.ok(first.finalText);
  assert.equal(first.status, 'completed');
  assert.equal(first.deliverable, null);
  const page = await resume(first.sessionId, { afterSeq: 0 });
  assert.ok(page.events.length && page.events.every(event => event.source === 'committed'));
  await assert.rejects(runTask('重复使用', { sessionId: first.sessionId }), { code: 'CONFLICT' });
  const signal = new AbortController();
  await assert.rejects(resume('missing', '继续', { signal: signal.signal }), { code: 'NOT_FOUND' });
  assert.equal(getEventListeners(signal.signal, 'abort').length, 0);
  const next = await resume(first.sessionId, '请继续', { signal: signal.signal });
  assert.equal(next.sessionId, first.sessionId);
  assert.ok(next.events.length > first.events.length);
  assert.equal(getEventListeners(signal.signal, 'abort').length, 0);
  await assert.rejects(kernel.resumeSuspended(first.sessionId, []), { code: 'RESUME_INVALID' });
  await assert.rejects(kernel.resumeSuspended(first.sessionId, [
    { requestId: 'missing', resumeToken: 'invalid', action: 'deny' },
  ]), { code: 'RESUME_INVALID' });
  const competing = new AbortController();
  const winner = resume(first.sessionId, '继续这一轮');
  const loser = resume(first.sessionId, '并发请求', { signal: competing.signal });
  competing.abort();
  signal.abort();
  await assert.rejects(loser, { code: 'SESSION_BUSY' });
  assert.ok((await winner).finalText);
  const sibling = runTask('独立任务', { sessionId: 'sibling' });
  const cancelled = runTask('开始', { sessionId: 'cancel-me' });
  kernel.cancel('cancel-me', { reason: 'user' });
  await assert.rejects(cancelled, { name: 'CancelledError', reason: 'user' });
  assert.ok((await sibling).finalText);
  const controller = new AbortController();
  const stopped = runTask('开始', { signal: controller.signal });
  controller.abort();
  await assert.rejects(stopped, { name: 'CancelledError', reason: 'user' });
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  await assert.rejects(runTask('已取消', { signal: controller.signal }), { name: 'CancelledError' });
  const closing = kernel.close();
  assert.equal(kernel.close(), closing);
  await closing;
  await assert.rejects(runTask('已关闭'), { code: 'NOT_READY' });
  assert.ok((await other.runTask('你好', { sessionId: 'first' })).finalText);
} finally {
  await Promise.all([kernel.close(), other.close()]);
}

const local = await AttestKernel.create('ollama:qwen3:8b');
try {
  assert.equal(local.capabilities().readiness?.model, 'configured-unprobed');
} finally {
  await local.close();
}
await assert.rejects(AttestKernel.create(' '), { code: 'INVALID_ARGUMENT' });
await assert.rejects(AttestKernel.create('not-a-provider'), { code: 'NOT_FOUND' });
await assert.rejects(AttestKernel.create('mock', { maxSteps: -1 }), { code: 'CONFIG_ERROR' });
await assert.rejects(AttestKernel.create('mock', { workspaceRoot: ' ' }), { code: 'CONFIG_ERROR' });
process.stdout.write(JSON.stringify({ passed: true }));
