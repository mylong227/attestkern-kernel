import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { AttestKernel, AttestError, ErrorCode, MemoryStorage } from '../../src/index.ts';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'attestkern-sdk-result-'));
  vi.stubEnv('ATTESTKERN_HOME', join(root, 'home'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

test('任务结果只读，现场通知不能代替已提交游标，重连不触发新任务', async () => {
  const calls = vi.fn(async () => ({ text: 'answer', reasoning: 'private-thought' }));
  const live: string[] = [];
  const kernel = await AttestKernel.create({
    workspaceRoot: root, onEvent: event => { live.push(event.source); },
    integrations: { model: { name: 'test', generate: calls } },
  });
  try {
    const first = await kernel.runTask('private-question');
    assert.equal(first.status, 'completed');
    assert.equal(first.deliverable, null);
    assert.equal(first.persistence, 'committed');
    assert.equal(first.usage.tokens, first.usageTokens);
    assert.ok(Object.isFrozen(first) && Object.isFrozen(first.reasons));
    assert.doesNotMatch(JSON.stringify(first), /private-|"events"|payload/u);
    const next = await kernel.resume(first.sessionId, 'continue');
    assert.equal(next.status, 'completed');
    assert.equal(next.sessionId, first.sessionId);
    const count = live.length;
    assert.ok(count && live.every(source => source === 'live'));
    const page = await kernel.resume(first.sessionId, { afterSeq: 0, limit: 1 });
    assert.equal(page.events.length, 1);
    assert.equal(page.hasMore, true);
    const rest = await kernel.resume(first.sessionId, { afterSeq: page.nextSeq });
    const events = [...page.events, ...rest.events];
    assert.deepEqual(events.map(e => e.seq), next.events.map(e => e.seq));
    assert.ok(events.every(e => e.source === 'committed'));
    assert.doesNotMatch(JSON.stringify(events), /private-|payload/u);
    assert.equal((await kernel.resume(first.sessionId, { afterSeq: rest.nextSeq })).events.length, 0);
    await assert.rejects(kernel.resume(first.sessionId, { afterSeq: -1 }), { code: 'INVALID_ARGUMENT' });
    assert.equal(calls.mock.calls.length, 2);
    assert.equal(live.length, count);
  } finally {
    await kernel.close();
  }
});

test('保存失败不把进度当成提交，已有文本也不能掩盖保存失败', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: root, integrations: {
      storage: { name: 'failing', load: async () => [], save: async () => { throw new Error('private-write'); } },
    },
  });
  try {
    const out = await kernel.runTask('hello');
    assert.ok(out.finalText);
    assert.equal(out.status, 'failed');
    assert.equal(out.persistence, 'failed');
    assert.ok(out.reasons.includes('not-saved'));
    assert.doesNotMatch(JSON.stringify(out), /private-write/u);
    await assert.rejects(kernel.resume(out.sessionId, { afterSeq: 0 }), { code: 'NOT_FOUND' });
  } finally {
    await kernel.close();
  }
});

test('关闭与非法调用返回可处理的错误，保留会话编号和错误链', async () => {
  const kernel = await AttestKernel.create('mock', { workspaceRoot: root });
  await assert.rejects(kernel.resume('missing', '继续'), {
    sessionId: 'missing', code: 'NOT_FOUND', retryable: false, nextAction: 'check_input',
  });
  await kernel.close();
  assert.throws(() => kernel.capabilities(), { code: 'NOT_READY', nextAction: 'check_configuration' });
  await assert.rejects(kernel.resume('closed', { afterSeq: 0 }), {
    sessionId: 'closed', code: 'NOT_READY', retryable: false, nextAction: 'check_configuration',
  });
  await assert.rejects(AttestKernel.create(' '), error => error instanceof Error && error.cause instanceof Error
    && 'code' in error && error.code === 'INVALID_ARGUMENT' && 'nextAction' in error);
});

test('执行中取消保留会话和实际保存结果，其他会话继续运行', async () => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<{ text: string }>();
  let first = true;
  const kernel = await AttestKernel.create({
    workspaceRoot: root, integrations: { model: {
      name: 'interruptible', generate: async () => {
        if (!first) return { text: 'unrelated' };
        first = false;
        entered.resolve();
        return finish.promise;
      },
    } },
  });
  try {
    const request = kernel.runTask('start', { sessionId: 'target' });
    await entered.promise;
    const sibling = kernel.runTask('continue', { sessionId: 'sibling' });
    kernel.cancel('target');
    finish.resolve({ text: 'late' });
    const result = await request;
    assert.equal(result.sessionId, 'target');
    assert.equal(result.status, 'cancelled');
    assert.equal(result.error?.code, 'CANCELLED');
    assert.equal(result.persistence, 'committed');
    assert.ok(result.reasons.includes('user'));
    assert.equal((await sibling).status, 'completed');
  } finally {
    finish.resolve({ text: 'cleanup' });
    await kernel.close();
  }
});

test('重连拒绝跨会话和逆序记录，缺号的旧记录不占游标', async () => {
  const record = { id: 'e', sessionId: 'mine', type: 'user', timestamp: '', payload: { text: 'private' } } as const;
  let history: (typeof record & { seq?: number })[] = [record, { ...record, seq: 2 }];
  const kernel = await AttestKernel.create({ workspaceRoot: root,
    integrations: { storage: { name: 'history', load: async () => history, save: async () => {} } } });
  try {
    const page = await kernel.resume('mine', { afterSeq: 0 });
    assert.equal(page.events.length, 1);
    assert.equal(page.nextSeq, 2);
    await assert.rejects(kernel.resume('other', { afterSeq: 0 }), { code: 'STORAGE_CORRUPT' });
    history = [{ ...record, seq: 2 }, { ...record, seq: 1 }];
    await assert.rejects(kernel.resume('mine', { afterSeq: 0, limit: 1 }), { code: 'STORAGE_CORRUPT' });
  } finally {
    await kernel.close();
  }
});

test('JavaScript 对接错误均带稳定诊断，非法重连和命令不会派发模型', async () => {
  const generate = vi.fn(async () => ({ text: 'never' }));
  const kernel = await AttestKernel.create({ workspaceRoot: root, integrations: {
    model: { name: 'unused', generate },
  } });
  const invalid = { code: 'INVALID_ARGUMENT', retryable: false, nextAction: 'check_input' };
  try {
    for (const args of [[null], ['text', null], ['text', { sessionId: ' ' }]]) {
      await assert.rejects(Reflect.apply(kernel.runTask, kernel, args), invalid);
    }
    for (const args of [
      ['a', null], ['a', {}], ['a', { afterSeq: 0, prompt: 'run' }],
      ['a', { afterSeq: 0, limit: 129 }], ['a', { afterSeq: 0 }, {}],
      ['a', { afterSeq: '1' }], ['a', { afterSeq: 0, limit: null }], ['a', 'text', []],
    ]) await assert.rejects(Reflect.apply(kernel.resume, kernel, args), invalid);
    for (const commands of [undefined, [], [null]]) {
      await assert.rejects(Reflect.apply(kernel.resumeSuspended, kernel, ['a', commands]), { code: 'RESUME_INVALID' });
    }
    for (const options of [null, { reason: 'all' }]) {
      assert.throws(() => Reflect.apply(kernel.cancel, kernel, ['a', options]), invalid);
    }
    assert.throws(() => kernel.cancel(''), invalid);
    kernel.cancel('a', {});
    await assert.rejects(Reflect.apply(kernel.close, kernel, [null]), invalid);
    await assert.rejects(kernel.close({ timeoutMs: 0 }), invalid);
    assert.equal(generate.mock.calls.length, 0);
  } finally {
    const closing = kernel.close();
    assert.equal(closing, kernel.close());
    await closing;
  }
});

test('会话竞争可等待，权限和配置错误不能当作可重试的执行失败', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: root, integrations: { storage: {
      name: 'guarded', load: async sessionId => {
        if (sessionId === 'restricted') throw new AttestError(ErrorCode.PERMISSION_DENIED, 'restricted');
        return [];
      }, save: async () => {},
    } },
  });
  try {
    const task = kernel.runTask('start', { sessionId: 'busy' });
    await assert.rejects(kernel.resume('busy', 'second'), { code: 'SESSION_BUSY', nextAction: 'wait', retryable: true });
    await task;
    await assert.rejects(kernel.resume('restricted', { afterSeq: 0 }), {
      code: 'PERMISSION_DENIED', retryable: false, nextAction: 'request_permission',
    });
    await assert.rejects(kernel.runTask('cancel', { signal: AbortSignal.abort() }), {
      code: 'CANCELLED', name: 'CancelledError', reason: 'user', retryable: false,
    });
  } finally { await kernel.close(); }
  vi.stubEnv('DEEPSEEK_API_KEY', undefined);
  await assert.rejects(AttestKernel.create('deepseek', { workspaceRoot: root }), {
    code: 'NOT_CONFIGURED', nextAction: 'check_configuration', retryable: false,
  });
});

test('单入口签证以本轮实际保存为准，之后成功不能清除先前的强制审计失败', async () => {
  const storage = new MemoryStorage();
  const kernel = await AttestKernel.create({
    workspaceRoot: root, policy: { requireAudit: true }, features: { receipts: true },
    integrations: { storage: {
      name: 'intermittent',
      save: async (id, events) => {
        if (id !== 'lost') await storage.save(id, events);
      },
      load: id => storage.load(id),
    } },
  });
  try {
    const lost = await kernel.runTask('first', { sessionId: 'lost' });
    assert.equal(lost.status, 'failed');
    assert.equal(lost.error?.code, 'VERIFICATION_FAILED');
    assert.ok(lost.reasons.includes('audit-unconfirmed'));
    const next = await kernel.runTask('second', { sessionId: 'saved' });
    assert.equal(next.status, 'completed');
    assert.equal(next.certificateIssued, true);
    assert.equal(next.deliverable, null);
  } finally { await assert.rejects(kernel.close(), { code: 'VERIFICATION_FAILED' }); }
});

test('模型异常保留原始错误链和实际会话，不重试已开始的回合', async () => {
  const failure = new AttestError(ErrorCode.PERMISSION_DENIED, 'private-provider-text');
  const generate = vi.fn(async () => Promise.reject(failure));
  const kernel = await AttestKernel.create({
    workspaceRoot: root, integrations: { model: { name: 'refusing', generate } },
  });
  try {
    const out = await kernel.runTask('start');
    assert.equal(out.status, 'failed');
    assert.ok(out.sessionId && out.error && 'cause' in out.error);
    assert.equal(out.error.retryable, false);
    assert.equal(out.error.nextAction, 'inspect_session');
    assert.equal(generate.mock.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(out), /private-provider-text/u);
  } finally { await kernel.close(); }
});
