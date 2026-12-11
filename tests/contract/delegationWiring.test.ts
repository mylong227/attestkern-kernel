/**
 * 契约测试：`config.delegation` 注入后，工具层按委托 scope 再收窄（不在 scope 内即拒）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  AutoApproval,
  MemoryStorage,
  PassthroughSandbox,
  type ModelOutput,
  type ModelPort,
  type ModelRequest,
} from '../../src/index.ts';
import { DelegationChain } from '../../src/receipts.ts';
import { Ed25519AgentIdentity } from '../../src/adaptersPublic.ts';
import { AdapterCombinationGuard, AttestKernel } from '../../src/embed.ts';

class ShellScriptModel implements ModelPort {
  public readonly name = 'delegation-script';
  private calls = 0;

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    this.calls += 1;
    if (this.calls === 1) {
      return {
        toolCalls: [{ id: 'read-1', name: 'read_file', arguments: { path: 'a.txt' } }],
      };
    }
    if (this.calls === 2) {
      return {
        toolCalls: [{ id: 'shell-1', name: 'shell', arguments: { command: 'echo hi' } }],
      };
    }
    return { text: 'done' };
  }
}

/** 连续读同一个文件两次（用于 maxCalls 运行时扣减）。 */
class ReadTwiceModel implements ModelPort {
  public readonly name = 'delegation-read-twice';
  private calls = 0;

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    this.calls += 1;
    if (this.calls <= 2) {
      return {
        toolCalls: [
          { id: `read-${String(this.calls)}`, name: 'read_file', arguments: { path: 'a.txt' } },
        ],
      };
    }
    return { text: 'done' };
  }
}

test('delegation-wiring：maxCalls 在运行时扣减，超预算拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-delegation-max-'));
  await writeFile(join(root, 'a.txt'), 'hello', 'utf8');
  const identity = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-root' });
  const delegation = DelegationChain.issueRoot({
    principal: 'user:test',
    agentId: 'agent-root',
    scopes: ['read_file'],
    maxCalls: 1,
    ttlSeconds: 600,
    now: new Date(),
    signer: identity,
  });
  const kernel = await AttestKernel.create({
    workspaceRoot: root,
    model: new ReadTwiceModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: false,
    config: { delegation, delegationSigner: identity, auditRecords: false },
  });
  const result = await kernel.runTask('读两次');
  const results = result.events.filter(
    (event) =>
      event.type === 'tool_result' &&
      (event.payload as { callId?: string }).callId?.startsWith('read-') === true,
  );
  assert.equal(results.length, 2);
  assert.equal((results[0]?.payload as { ok?: boolean }).ok, true);
  assert.equal((results[1]?.payload as { ok?: boolean }).ok, false);
  assert.match((results[1]?.payload as { error?: string }).error ?? '', /exhausted|预算/u);
});

test('delegation-wiring：scope 外的工具在委托运行时被拒', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-delegation-'));
  await writeFile(join(root, 'a.txt'), 'hello', 'utf8');
  const identity = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-root' });
  const delegation = DelegationChain.issueRoot({
    principal: 'user:test',
    agentId: 'agent-root',
    scopes: ['read_file'],
    ttlSeconds: 600,
    now: new Date('2026-11-09T00:00:00.000Z'),
    signer: identity,
  });
  const kernel = await AttestKernel.create({
    workspaceRoot: root,
    model: new ShellScriptModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    workbench: false,
    receipts: false,
    config: { delegation, auditRecords: true },
  });
  const result = await kernel.runTask('执行 shell');
  const shellResult = result.events.find(
    (event) =>
      event.type === 'tool_result' &&
      (event.payload as { callId?: string }).callId === 'shell-1',
  );
  assert.ok(shellResult !== undefined, '应有 shell 的工具结果（拒绝也要回填）');
  const payload = shellResult.payload as { ok?: boolean; error?: string };
  assert.equal(payload.ok, false);
  assert.match(payload.error ?? '', /委托令牌|authority\.scopes/u);
  assert.ok(
    result.events.some(
      (event) =>
        event.type === 'audit' &&
        (event.payload as { record?: { kind?: string } }).record?.kind === 'delegation',
    ),
    '允许的委托工具调用应写 delegation 审计记录',
  );
});
