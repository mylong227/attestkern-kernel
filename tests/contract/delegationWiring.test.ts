/**
 * 契约测试：`config.delegation` 注入后，工具层按委托 scope 再收窄（不在 scope 内即拒）。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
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
import { OmniKernel } from '../../src/embed.ts';
import { DelegationChain } from '../../src/receipts.ts';
import { Ed25519AgentIdentity } from '../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';

class ShellScriptModel implements ModelPort {
  public readonly name = 'delegation-script';
  private calls = 0;

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    this.calls += 1;
    if (this.calls === 1) {
      return {
        toolCalls: [{ id: 'shell-1', name: 'shell', arguments: { command: 'echo hi' } }],
      };
    }
    return { text: 'done' };
  }
}

test('delegation-wiring：scope 外的工具在委托运行时被拒', async () => {
  const root = await mkdtemp(join(tmpdir(), 'omni-delegation-'));
  const identity = new Ed25519AgentIdentity({ agentRuntimeId: 'agent-root' });
  const delegation = DelegationChain.issueRoot({
    principal: 'user:test',
    agentId: 'agent-root',
    scopes: ['read_file'],
    ttlSeconds: 600,
    now: new Date('2026-11-09T00:00:00.000Z'),
    signer: identity,
  });
  const kernel = await OmniKernel.create({
    workspaceRoot: root,
    model: new ShellScriptModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    workbench: false,
    receipts: false,
    config: { delegation, auditRecords: false },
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
});
