import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AttestKernel, MockModel, MemoryStorage, type AttestConfig, type SandboxPort } from '../../src/index.ts';
import { minimumIsolation, isolationProof as proof } from '../fixtures/isolationProof.ts';

const create = (workspaceRoot: string, input: Partial<AttestConfig> & {
  minimumIsolation: NonNullable<Parameters<typeof AttestKernel.create>[0]>['minimumIsolation'];
}) => {
  const { minimumIsolation, ...config } = input;
  return AttestKernel.create({
    workspaceRoot, config, minimumIsolation, model: new MockModel(), storage: new MemoryStorage(),
    receipts: false, telemetry: false, workbench: false,
  });
};

test('未声明信任只能读取，缺少后端证明拒绝命令，拼错安全项直接拒绝启动', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sdk-unknown-'));
  const input = {
    workspaceRoot: root, model: new MockModel(), storage: new MemoryStorage(),
    receipts: false, telemetry: false, workbench: false,
    sandbox: { name: 'controlled', check: async () => ({ allowed: true as const }),
      wrapCommand: () => assert.fail('未授权后端不能包装命令') },
  };
  try {
    const typo = { ...input, minimumIsolaton: minimumIsolation };
    await assert.rejects(AttestKernel.create(typo), { code: 'CONFIG_ERROR' });
    const instance = await AttestKernel.create(input);
    try {
      const status = instance.capabilities().readiness;
      assert.equal(status?.commands, 'policy-denied');
      assert.deepEqual(status?.isolation?.missing, Object.keys(proof.axes));
      const sandbox = instance.runtime.sandbox;
      assert.equal((await sandbox.check({ kind: 'command', target: 'test' })).allowed, false);
      assert.throws(() => sandbox.wrapCommand?.('test', root), { code: 'PERMISSION_DENIED' });
    } finally {
      await instance.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('未确认来源默认要求四轴，SDK 缺证据、无包装、非法键与提权后端均拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sdk-isolation-'));
  let wraps = 0;
  const port: SandboxPort = {
    name: 'controlled', check: async () => ({ allowed: true }),
    wrapCommand: command => { wraps++; return command; },
  };
  try {
    const sandbox = { ...port, isolationEvidence: () => ({ ...proof, workspaceRoot: root }) };
    const unproven = { ...port, isolationEvidence: () => ({
      ...proof, workspaceRoot: root, axes: { 'workspace-write-only': 'proven' as const },
    }) };
    for (const config of [
      { sandbox: port }, { sandbox: unproven }, { sandbox, elevatedSandbox: unproven },
      { sandbox: { name: port.name, check: port.check, isolationEvidence: () => ({ ...proof, workspaceRoot: root }) } },
      { sandbox, minimumIsolation: { ...minimumIsolation, required: ['blocked-egress', 'blocked-egress'] as const } },
      { sandbox, minimumIsolation: { ...minimumIsolation, policyVersion: ' ' } },
      { sandbox, minimumIsolation: { ...minimumIsolation, typo: true } },
    ]) await assert.rejects(create(root, { minimumIsolation, ...config }), { code: 'CONFIG_ERROR' });
    assert.equal(wraps, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('SDK 只读报告不执行命令，保留报告端口并在撤销后阻止包装', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sdk-ready-'));
  let revoked = false;
  let wraps = 0;
  const verificationReporter = { begin: () => assert.fail('readiness must not start a check') };
  const sandbox: SandboxPort = {
    name: 'controlled', check: async () => ({ allowed: true }),
    isolationEvidence: () => revoked ? undefined : ({ ...proof, workspaceRoot: root }),
    wrapCommand: command => { wraps++; return command; },
  };
  const kernel = await create(root, { sandbox, minimumIsolation,
    selfVerify: { enabled: true, command: 'node --test', reporter: verificationReporter } });
  try {
    const status = kernel.capabilities().readiness;
    assert.equal(status?.model, 'mock');
    assert.equal(status?.storage, 'memory');
    assert.equal(status?.verification, 'reporter-configured');
    assert.equal(kernel.config.selfVerify?.reporter, verificationReporter);
    assert.deepEqual(status?.isolation?.required, Object.keys(proof.axes));
    assert.equal(status?.isolation?.satisfied, true);
    const port = kernel.runtime.sandbox;
    assert.equal((await port.check({ kind: 'command', target: 'sample' })).allowed, true);
    assert.equal(wraps, 0);
    assert.equal(port.wrapCommand?.('sample', root), 'sample');
    revoked = true;
    assert.equal(kernel.capabilities().readiness?.isolation?.satisfied, false);
    assert.equal((await port.check({ kind: 'command', target: 'sample' })).allowed, false);
    assert.throws(() => port.wrapCommand?.('sample', root), { code: 'PERMISSION_DENIED' });
    assert.throws(() => port.rescope?.(join(root, 'child')), { code: 'PERMISSION_DENIED' });
    assert.equal(wraps, 1);
  } finally {
    await kernel.close();
    await rm(root, { recursive: true, force: true });
  }
});
