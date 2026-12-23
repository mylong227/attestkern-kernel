/**
 * 阶段3步骤3.2-c：授权台账工厂端口判据——core/测试只认端口，
 * 真实工厂仍保持原子消费、重复签发 fail-closed；审计开启但工厂缺失时 Agent 拒绝启动。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { AuthorizationLedgerError } from '../../src/contracts/errors/authorizationLedgerError.ts';
import type { AuthorizationLedgerFactoryPort } from '../../src/contracts/ports/receipts/authorizationLedgerFactoryPort.ts';
import type { AuthorizationLedgerPort } from '../../src/contracts/ports/receipts/authorizationLedgerPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MockModel } from '../../src/kernel/adapters/model/mockModel.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { Runtime } from '../../src/kernel/composition/runtime.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { Agent } from '../../src/kernel/composition/agent.ts';
import { StepAuthorizationGate } from '../../src/kernel/core/loop/stepAuthorizationGate.ts';
import { AuthorizationLedgerFactory } from '../../src/kernel/receipts/authorizationLedger/authorizationLedgerFactory.ts';

test('真实工厂：issue → consume → 复用拒绝，端口语义与实现一致', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-c-auth-factory-'));
  try {
    const factory: AuthorizationLedgerFactoryPort = new AuthorizationLedgerFactory();
    const ledger = factory.open(workspace, 'sess-1');
    const token = ledger.issue({
      decisionId: 'dec:call-1',
      requestDigest: 'digest-1',
      policySnapshotHash: 'hash-1',
    });
    assert.equal(token.authorizationId, 'auth:dec:call-1');
    assert.equal(ledger.consume(token.authorizationId, 'digest-1', 'hash-1').ok, true);
    assert.equal(ledger.consume(token.authorizationId, 'digest-1', 'hash-1').code, 'REUSED');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('真实工厂：重复签发抛契约错误，门禁按契约类型分派 DUPLICATE_AUTHORIZATION', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-c-auth-dup-'));
  try {
    const ledger = new AuthorizationLedgerFactory().open(workspace, 'sess-2');
    const request = {
      decisionId: 'dec:call-1',
      requestDigest: 'digest-1',
      policySnapshotHash: 'hash-1',
    };
    ledger.issue(request);
    assert.throws(() => ledger.issue(request), AuthorizationLedgerError);

    const gate = new StepAuthorizationGate(new AuthorizationLedgerFactory().open(workspace, 'sess-2-gate'));
    const call = { id: 'call-1', name: 'read_file', arguments: {} };
    assert.ok(gate.authorize(call, 'digest-1', 'allow', 'hash-1').token !== undefined);
    assert.equal(
      gate.authorize(call, 'digest-1', 'allow', 'hash-1').denialCode,
      'DUPLICATE_AUTHORIZATION',
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('fake 端口可替换：门禁不依赖 AuthorizationLedger 实现', () => {
  const fake: AuthorizationLedgerPort = {
    issue: () => ({
      authorizationId: 'auth:fake',
      decisionId: 'dec:fake',
      requestDigest: 'digest',
      policySnapshotHash: 'hash',
      issuedAt: '2026-01-01T00:00:00.000Z',
      validUntil: '2030-01-01T00:00:00.000Z',
    }),
    consume: () => ({ ok: true }),
  };
  const gate = new StepAuthorizationGate(fake);
  const result = gate.authorize(
    { id: 'call-fake', name: 'read_file', arguments: {} },
    'digest',
    'allow',
    'hash',
  );
  assert.equal(result.token?.authorizationId, 'auth:fake');
  assert.equal(result.denialCode, undefined);
});

test('Agent：审计开启但缺 authorizationLedgerFactory ⇒ fail-closed（不静默跳过单次授权）', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-c-auth-nofactory-'));
  try {
    const config = ConfigFactory.build({
      workspaceRoot: workspace,
      maxSteps: 1,
      model: new MockModel(),
      storage: new MemoryStorage(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      events: new SilentEventPort(),
      auditRecords: true,
    });
    const runtime = await Runtime.createRuntime(config);
    const agent = new Agent({ ...runtime, authorizationLedgerFactory: undefined });
    await assert.rejects(() => agent.runTask('跑一次'), /authorizationLedgerFactory/u);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
