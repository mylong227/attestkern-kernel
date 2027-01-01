import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { AttestKernel } from '../../src/index.ts';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'attestkern-sdk-options-'));
  vi.stubEnv('ATTESTKERN_HOME', join(root, 'home'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

test.each(['jsonl', 'sqlite'] as const)('%s 新实例可续跑，其他工作区和租户无法读取原会话', async storage => {
  const second = join(root, 'second');
  await mkdir(second);
  const open = (workspaceRoot: string, tenantId: string) =>
    AttestKernel.create({ workspaceRoot, storage, integrations: { tenantId } });
  const first = await open(root, 'tenant-a');
  try {
    assert.equal(first.capabilities().storage, storage);
    const result = await first.runTask('开始', { sessionId: 'conversation' });
    assert.equal(result.persisted, true);
  } finally {
    const closing = first.close();
    assert.equal(first.close(), closing);
    await closing;
  }
  const restarted = await open(root, 'tenant-a');
  try {
    const result = await restarted.resume('conversation', '继续');
    assert.equal(result.events.filter(event => event.type === 'user').length, 2);
  } finally {
    await restarted.close();
  }
  for (const [dir, tenant] of [[second, 'tenant-a'], [root, 'tenant-b']] as const) {
    const isolated = await open(dir, tenant);
    try {
      await assert.rejects(isolated.resume('conversation', '继续'), { code: 'NOT_FOUND' });
    } finally {
      await isolated.close();
    }
  }
});

test('持久化不可用时拒绝创建，不能回退到内存', async () => {
  await writeFile(join(root, 'home'), 'occupied');
  await assert.rejects(AttestKernel.create('mock', { workspaceRoot: root, storage: 'sqlite' }), { code: 'NOT_READY' });
});

test('创建阶段校验非法快捷选项，统一提供可行动的配置错误', async () => {
  const external = { name: 'store', load: async () => [], save: async () => {} };
  const fakeModel = { name: 'test', generate: async () => ({ text: 'never' }) };
  const property = vi.fn();
  const options = [
    null, [], new Date(), { [Symbol('unknown')]: true }, { workspacRoot: root }, { workspaceRoot: ' ' },
    Object.defineProperty({}, 'storage', { value: 'memory' }),
    Object.defineProperty({}, 'onEvent', { enumerable: true, get: property }),
    { storage: 'bad' }, { policy: { costBudgetUsd: 0 } },
    { integrations: { model: fakeModel } }, { storage: 'jsonl', integrations: { storage: external } },
    { maxSteps: 2, policy: { maxSteps: 1 } }, { integrations: { tenantId: 'a' } },
    { integrations: { tenantId: ' ' } }, { onEvent: true }, { onApproval: 'auto' },
    { integrations: { storage: {} } }, { integrations: { storage: { name: 'test' } } },
    { integrations: { storage: { name: 'test', load: external.load } } },
    { integrations: { model: {} } }, { integrations: { model: { name: 'invalid' } } },
    { integrations: { authZenPolicy: {} } },
    { integrations: { authZenPolicy: { decisionPort: { evaluate: property }, expectedPolicyHash: '' } } },
    { policy: { requireAudit: 'true' } }, { features: { longTermMemory: 1 } },
    { features: { receipts: { persist: 'yes' } } }, { features: { receipts: { certificates: 'yes' } } },
    ...[false, { persist: false }, { certificates: false }].map(receipts => ({
      policy: { requireAudit: true }, features: { receipts },
    })),
    { features: { telemetry: { dir: ' ' } } }, { features: { telemetry: 'yes' } },
    { integrations: { sandbox: { name: 'x' } } }, { integrations: { telemetry: { record() {} } } },
    { features: { mcp: true } },
    { features: { mcp: { timeoutMs: 0 } }, integrations: { mcpServers: [{ name: 'local' }] } },
    { integrations: { mcpServers: [{ name: 'local', url: 'http://127.0.0.1:1/mcp' }] } },
    { features: { telemetry: true }, integrations: { telemetry: { record() {}, read() {}, verify() {} }, mcpServers: [] } },
    { riskAcknowledgement: 'unsafe-adapter-combination' },
  ];
  const rejected = { code: 'CONFIG_ERROR', retryable: false, nextAction: 'check_configuration' };
  for (const item of options) {
    await assert.rejects(Reflect.apply(AttestKernel.create, AttestKernel, ['mock', item]), rejected);
  }
  await assert.rejects(Reflect.apply(AttestKernel.create, AttestKernel, [{ model: fakeModel, policy: {} }]), rejected);
  await assert.rejects(Reflect.apply(AttestKernel.create, AttestKernel, [{ storage: 'memory' }, {}]), rejected);
  await assert.rejects(Reflect.apply(AttestKernel.create, AttestKernel, [{}, {}]), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(Reflect.apply(AttestKernel.create, AttestKernel, [
    { storage: 'memory', riskAcknowledgement: 'unsafe-adapter-combination' },
  ]), { code: 'CONFIG_ERROR', message: /受限执行/u });
  assert.equal(property.mock.calls.length, 0);
});

test('强制审计无法证明保存时不允许成功收口，显式关闭参数不能放宽要求', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: root, maxSteps: 3, policy: { requireAudit: true },
    features: { receipts: { certificates: true }, longTermMemory: true },
    integrations: { storage: {
      name: 'unavailable', load: async () => [], save: async () => Promise.reject(new Error('write failure')),
    } },
  });
  try {
    const task = await kernel.runTask('start');
    assert.equal(task.status, 'failed');
    assert.ok(task.reasons.includes('audit-unconfirmed') && task.reasons.includes('not-saved'));
  } finally {
    await assert.rejects(kernel.close({ requireAudit: false }), { code: 'VERIFICATION_FAILED' });
  }
});

test('宿主存储仅借用，失败回收和正常关停都不代关', async () => {
  const close = vi.fn();
  const storage = { name: 'external', load: async () => [], save: async () => undefined, close };
  const kernel = await AttestKernel.create({ workspaceRoot: root, integrations: { storage } });
  assert.equal(kernel.capabilities().storage, 'external');
  await kernel.close();
  await assert.rejects(AttestKernel.create('missing-provider', { workspaceRoot: root, integrations: { storage } }));
  assert.equal(close.mock.calls.length, 0);
});

test('宿主的遥测与沙箱端口经 integrations 接入任务入口，内核不替宿主关停它们', async () => {
  const kernel = await AttestKernel.create({
    workspaceRoot: root,
    integrations: {
      telemetry: { name: 'host-telemetry', record: () => 1, read: () => [], verify: () => ({}) } as never,
      sandbox: { name: 'host-sandbox', check: async () => ({ allowed: true }) } as never,
    },
  });
  try {
    assert.equal((await kernel.runTask('你好')).status, 'completed');
    assert.equal(kernel.capabilities().readiness?.model, 'mock');
  } finally {
    await kernel.close();
  }
});

test('进度仅含有序元数据和已打码正文，通知异常不改变任务结果', async () => {
  const seen: string[] = [];
  const sequences: number[] = [];
  const kernel = await AttestKernel.create({
    workspaceRoot: root,
    onEvent: event => {
      seen.push(JSON.stringify(event));
      if (event.seq !== undefined) sequences.push(event.seq);
      return event.type === 'user' ? Promise.reject() : undefined;
    },
    integrations: {
      model: {
        name: 'progress', generate: async () => ({ text: 'done' }),
        stream: async (_request, callbacks) => {
          callbacks.onText?.('Bearer abc');
          callbacks.onText?.('defghijk\n');
          return { text: 'done', reasoning: 'hidden-thoughts' };
        },
      },
    },
  });
  try {
    const result = await kernel.runTask('private-prompt');
    assert.equal(result.finalText, 'done');
    assert.match(seen.join(''), /text_delta/u);
    assert.doesNotMatch(seen.join(''), /abcdefghijk|private-prompt|hidden-thoughts|payload|resumeToken/u);
    assert.deepEqual(sequences, result.events.map(event => event.seq).filter(seq => seq !== undefined));
  } finally {
    await kernel.close();
  }
});

test('审批挂起后通过已有命令拒绝，不能重复消费同一个决定', async () => {
  const called = vi.fn();
  let requested = false;
  const open = () => AttestKernel.create({
    storage: 'sqlite', workspaceRoot: root, policy: { maxSteps: 3 },
    onApproval: () => 'suspend',
    integrations: {
      model: {
        name: 'approval',
        generate: async () => {
          if (requested) return { text: 'done' };
          requested = true;
          return { toolCalls: [{ id: 'request', name: 'approval_probe', arguments: { command: 'echo private-body' } }] };
        },
      },
      extraTools: [{
        definition: { name: 'approval_probe', description: '审批用例',
          parameters: { type: 'object', properties: { command: { type: 'string' } } } },
        handler: async call => {
          called();
          return { callId: call.id, ok: true, output: 'done' };
        },
      }],
    },
  });
  const first = await open();
  const result = await first.runTask('请求审批').finally(() => first.close());
  const pending = result.pendingRequests?.[0];
  assert.ok(pending && result.interrupted);
  assert.equal(result.status, 'waiting');
  assert.ok(result.reasons.includes('suspended'));
  assert.ok(!JSON.stringify(result).includes(pending.resumeToken));
  assert.doesNotMatch(JSON.stringify(result), /private-body|"target"/u);
  const command = { requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'deny' } as const;
  const next = await open();
  try {
    const resumed = await next.resumeSuspended(result.sessionId, [command]);
    assert.equal(resumed.status, 'completed');
    assert.equal(resumed.sessionId, result.sessionId);
    assert.ok(!resumed.reasons.includes('suspended'));
    await assert.rejects(next.resumeSuspended(result.sessionId, [command]), { code: 'RESUME_INVALID' });
    assert.equal(called.mock.calls.length, 0);
  } finally {
    await next.close();
  }
});
