/**
 * 覆盖补测（wave6 / 子代理）：`subagent/subagentRunner.ts` 的委托签发面——
 *  - request.delegation / delegationUsage 透传；
 *  - 有签名身份时：有父令牌走 attenuate（parentSigner 与 parentTrust+revocations 两种校验源），
 *    无父令牌走 issueRoot；无身份时不伪造 token；
 *  - 成功结果如实回传 verificationState。
 *
 * 桩注入：身份用确定性 sign/verify（非真实 Ed25519），模型/工具/存储全内存，不起子进程。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemorySpill } from '../../../../src/kernel/adapters/spill/memorySpill.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { DelegationChain } from '../../../../src/kernel/security/delegationChain.ts';
import { SubagentRunner } from '../../../../src/kernel/subagent/subagentRunner.ts';
import type { AgentIdentityPort } from '../../../../src/contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { DelegationToken } from '../../../../src/contracts/ports/runtime/delegation/delegationToken.ts';
import type { ModelOutput, ModelPort } from '../../../../src/contracts/ports/model/model.ts';
import { subagentRuntimeFactory } from '../../../../src/kernel/composition/subagentRuntimeFactory.ts';
import type { SubagentExecutionPorts } from '../../../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';

process.env.ATTESTKERN_REPO_MAP = '0';
process.env.ATTESTKERN_REVIEW = 'off';

/** 确定性身份桩：sign/verify 同源（只验证实现接线，不声称密码学强度）。 */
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

/** 恒返回最终文本的模型（一步收敛）。 */
const finalModel = (): ModelPort => ({
  name: 'final-stub',
  generate: async (): Promise<ModelOutput> =>
    ({ text: '子任务完成', toolCalls: [], finishReason: 'stop', usageTokens: 3 }) as unknown as ModelOutput,
});

/** 子代工具视图桩。 */
const toolsOf = (): ToolPort => ({
  name: 'subagent-tools',
  list: () => [
    { name: 'run_code', description: 'code', parameters: { type: 'object', properties: {} } },
    { name: 'web_fetch', description: 'fetch', parameters: { type: 'object', properties: {} } },
    { name: 'shell.run', description: 'run', parameters: { type: 'object', properties: {} } },
  ],
  execute: async (call) => ({ callId: call.id, ok: true, output: `ok:${call.name}` }),
});

/** 组装最小端口集（可覆盖委托字段）。 */
const portsOf = (workspaceRoot: string, overrides: Partial<SubagentExecutionPorts>): SubagentExecutionPorts =>
  ({
    childRuntime: subagentRuntimeFactory,
    model: finalModel(),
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

test('SubagentRunner：有父令牌 + parentSigner ⇒ 衰减出子令牌；无父令牌 ⇒ 签发根令牌', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-subagent-'));
  try {
    const childSigner = identityOf('child');
    // 生产语义：父令牌由**同一运行时身份**签发（delegationSigner），子令牌再由它衰减签名。
    const parent = DelegationChain.issueRoot({
      principal: 'local',
      agentId: 'parent',
      scopes: ['web_fetch', 'shell.run'],
      ttlSeconds: 3600,
      signer: childSigner,
    });
    const attenuatedRunner = new SubagentRunner(
      portsOf(workspace, { delegationSigner: childSigner, delegation: parent, delegationPrincipal: 'local' }),
      2,
    );
    const attenuated = await attenuatedRunner.run({
      task: '带父令牌的子任务',
      parentSessionId: 'parent-1',
      depth: 1,
    });
    assert.equal(attenuated.ok, true);
    assert.equal(typeof attenuated.verificationState, 'string', '成功结果必须如实回传验证状态');

    const rootRunner = new SubagentRunner(
      portsOf(workspace, { delegationSigner: childSigner, delegationPrincipal: 'local' }),
      2,
    );
    const rooted = await rootRunner.run({ task: '无父令牌的子任务', parentSessionId: 'parent-2', depth: 1 });
    assert.equal(rooted.ok, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('SubagentRunner：parentTrust + revocations 校验源可用时同样衰减成功', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-subagent-trust-'));
  try {
    const parentSigner = identityOf('parent-trust');
    const childSigner = identityOf('child-trust');
    const parent = DelegationChain.issueRoot({
      principal: 'local',
      agentId: 'parent',
      scopes: ['web_fetch'],
      ttlSeconds: 3600,
      signer: parentSigner,
    });
    const runner = new SubagentRunner(
      portsOf(workspace, {
        delegationSigner: childSigner,
        delegation: parent,
        delegationTrust: { verifierFor: (kid: string) => (kid === 'parent-trust' ? parentSigner : undefined) },
        delegationRevocations: { isRevoked: () => false },
      }),
      2,
    );
    const result = await runner.run({ task: '跨 issuer 信任根子任务', parentSessionId: 'parent-3', depth: 1 });
    assert.equal(result.ok, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('SubagentRunner：variables 数据信道并列注入 get_variable；trust 无吊销表也可衰减', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-subagent-vars-'));
  try {
    const parentSigner = identityOf('parent-vars');
    const childSigner = identityOf('child-vars');
    const parent = DelegationChain.issueRoot({
      principal: 'local',
      agentId: 'parent',
      scopes: ['web_fetch'],
      ttlSeconds: 3600,
      signer: parentSigner,
    });
    const runner = new SubagentRunner(
      portsOf(workspace, {
        delegationSigner: childSigner,
        delegation: parent,
        delegationTrust: { verifierFor: (kid: string) => (kid === 'parent-vars' ? parentSigner : undefined) },
      }),
      2,
    );
    const result = await runner.run({
      task: '带变量信道的子任务',
      parentSessionId: 'parent-6',
      depth: 1,
      variables: { input: 'hello' },
    });
    assert.equal(result.ok, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('SubagentRunner：request.delegation 优先、delegationUsage 透传；无签名身份不伪造令牌', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-subagent-explicit-'));
  try {
    const signer = identityOf('parent-explicit');
    const explicit: DelegationToken = DelegationChain.issueRoot({
      principal: 'local',
      agentId: 'parent',
      scopes: ['web_fetch'],
      ttlSeconds: 300,
      signer,
    });
    const runner = new SubagentRunner(portsOf(workspace, { delegationSigner: signer }), 2);
    const result = await runner.run({
      task: '显式令牌 + 预算',
      parentSessionId: 'parent-4',
      depth: 1,
      delegation: explicit,
      delegationUsage: { used: 0, maxCalls: 2 },
    });
    assert.equal(result.ok, true);
    assert.equal(result.depth, 1);

    const granted: string[][] = [];
    const anonymous = new SubagentRunner(portsOf(workspace, {}), 2, names => granted.push([...names]));
    const anonymousResult = await anonymous.run({ task: '无身份子任务', parentSessionId: 'parent-5', depth: 1 });
    assert.equal(anonymousResult.ok, true);
    await anonymous.run({ task: '显式请求', parentSessionId: 'parent-6', depth: 1, tools: ['web_fetch', 'run_code'] });
    assert.equal(granted[0]?.includes('run_code'), false);
    assert.deepEqual(granted[1], ['web_fetch']);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
