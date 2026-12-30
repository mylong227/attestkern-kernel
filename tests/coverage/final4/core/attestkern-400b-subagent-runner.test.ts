/**
 * 覆盖补收口（批次 400b）：`subagent/subagentRunner.ts` 残余分支。
 *
 * 基线（rows11）：2 语句 / 8 分支。补的是：致命错误转失败结果（真实 sessionId/aborted、
 * 空事件桥兜底）、父令牌临期时省略 ttl、无 principal 时签发根令牌、以及成功结果的
 * 「空轨迹/无派生用量/无验证状态」缺省面。
 *
 * `Agent` 用模块桩控制返回值（本文件只测 SubagentRunner 的装配/汇总，不重复跑子代循环）；
 * 委托签发仍用真实 DelegationChain + 确定性身份桩（非密码学强度）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemorySpill } from '../../../../src/kernel/adapters/spill/memorySpill.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { DelegationChain } from '../../../../src/kernel/security/delegationChain.ts';
import { SubagentRunner } from '../../../../src/kernel/subagent/subagentRunner.ts';
import type { AgentIdentityPort } from '../../../../src/contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { ModelOutput, ModelPort } from '../../../../src/contracts/ports/model/model.ts';
import { subagentRuntimeFactory } from '../../../../src/kernel/composition/subagentRuntimeFactory.ts';
import type { SubagentExecutionPorts } from '../../../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';

const hoisted = vi.hoisted(() => ({ outcome: undefined as unknown }));

vi.mock('../../../../src/kernel/composition/agent.ts', () => ({
  Agent: class {
    public async runTask(): Promise<unknown> {
      if (hoisted.outcome instanceof Error) throw hoisted.outcome;
      return hoisted.outcome;
    }
  },
}));

const identityOf = (id: string): AgentIdentityPort => {
  const sign = (payload: string): string => Buffer.from(`${id}:${payload}`, 'utf8').toString('base64');
  return {
    runtimeId: () => id,
    publicKeySsh: () => `ssh-ed25519 ${id}`,
    sign,
    verify: (payload, signature) => signature === sign(payload),
    signAssertion: () => id,
    verifyAssertion: () => null,
    authorizationHeader: () => `AgentAssertion ${id}`,
  };
};

const modelOf = (): ModelPort => ({
  name: 'unused-final-stub',
  generate: async (): Promise<ModelOutput> =>
    ({ text: '不应被调用', toolCalls: [], finishReason: 'stop' }) as unknown as ModelOutput,
});

const toolsOf = (): ToolPort => ({
  name: 'subagent-tools',
  list: () => [
    { name: 'web_fetch', description: 'fetch', parameters: { type: 'object', properties: {} } },
  ],
  execute: async (call) => ({ callId: call.id, ok: true, output: `ok:${call.name}` }),
});

const portsOf = (workspaceRoot: string, overrides: Partial<SubagentExecutionPorts> = {}): SubagentExecutionPorts =>
  ({
    childRuntime: subagentRuntimeFactory,
    model: modelOf(),
    tools: toolsOf(),
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    sandbox: new PassthroughSandbox(),
    approvals: new AutoApproval(),
    escalation: { name: 'none', decide: async () => 'abort' },
    elevatedSandbox: new PassthroughSandbox(),
    spill: new MemorySpill(),
    spiller: { apply: async (_tool: string, result: unknown) => result },
    workspaceRoot,
    maxSteps: 2,
    longTermMemory: {},
    goalMaxIterations: 1,
    ...overrides,
  }) as unknown as SubagentExecutionPorts;

test('结果汇总：空轨迹/无文本/无派生用量/无验证状态时逐项缺省', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-400b-subagent-empty-'));
  try {
    hoisted.outcome = {
      sessionId: 'sub-session',
      persisted: true,
      steps: 0,
      events: [],
      truncated: false,
      aborted: false,
    };
    const result = await new SubagentRunner(portsOf(workspace), 2).run({
      task: '空结果',
      parentSessionId: 'p-empty',
      depth: 1,
    });
    assert.equal(result.ok, true);
    assert.equal(result.output, '');
    assert.deepEqual(result.events, []);
    assert.equal('usageTokens' in result, false);
    assert.equal('verificationState' in result, false);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('致命错误：保留真实 sessionId（无事件时生成）、aborted 如实回传', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-400b-subagent-throw-'));
  try {
    hoisted.outcome = new Error('子代炸了');
    const controller = new AbortController();
    controller.abort('父取消');
    const result = await new SubagentRunner(portsOf(workspace), 2).run({
      task: '会抛错',
      parentSessionId: 'p-throw',
      depth: 1,
      signal: controller.signal,
    });
    assert.equal(result.ok, false);
    assert.equal(result.aborted, true);
    assert.match(result.error ?? '', /子代炸了/u);
    assert.ok(result.sessionId.length > 0);
    assert.deepEqual(result.events, []);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('委托签发：父令牌临期 ⇒ 省略 ttl；无 principal ⇒ 签发根令牌用 local', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-400b-subagent-deleg-'));
  try {
    const signer = identityOf('parent-400b');
    const parent = DelegationChain.issueRoot({
      principal: 'local',
      agentId: 'parent',
      scopes: ['web_fetch'],
      ttlSeconds: 1,
      signer,
    });
    const spy = vi.spyOn(DelegationChain, 'attenuate');
    hoisted.outcome = { sessionId: 'sub-deleg', steps: 0, events: [], truncated: false, aborted: false };
    const runner = new SubagentRunner(
      portsOf(workspace, { delegationSigner: signer, delegation: parent }),
      2,
    );
    await assert.rejects(
      runner.run({ task: '临期父令牌', parentSessionId: 'p-deleg', depth: 1 }),
      /DELEGATION_EXPIRY_ESCALATION/u,
      '临期父令牌按 EXPIRY_ESCALATION fail-closed',
    );
    const call = spy.mock.calls[0]?.[1];
    assert.equal(call?.ttlSeconds, undefined, '父令牌剩余不足 1s 时不得传入正 ttl');
    spy.mockRestore();

    const rootSpy = vi.spyOn(DelegationChain, 'issueRoot');
    hoisted.outcome = { sessionId: 'sub-root', persisted: true, steps: 0, events: [], truncated: false, aborted: false };
    const rootRunner = new SubagentRunner(portsOf(workspace, { delegationSigner: signer }), 2);
    const rooted = await rootRunner.run({ task: '无 principal', parentSessionId: 'p-root', depth: 1 });
    assert.equal(rooted.ok, true);
    assert.equal(rootSpy.mock.calls[0]?.[0].principal, 'local');
    rootSpy.mockRestore();
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
