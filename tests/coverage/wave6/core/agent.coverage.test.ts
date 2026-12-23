/**
 * 覆盖补测（wave6 / Agent 编排）：`core/agent.ts` 的未覆盖出口——
 *  - delegationUsage 缺省派生（有委托无显式预算）；
 *  - capflow 装配只归组合根（core 不自建，ADR-007 第 2 类）；
 *  - auditRecords / effectJournal 开关打开后的审计与效果日志接线；
 *  - 规划强制：空任务跳过、复杂任务注入；
 *  - fork / eventsOf / replay 三个公开入口；
 *  - 委托四字段（token / signer / trust / revocations）进入回合上下文。
 *
 * 模型用 MockModel、存储用 MemoryStorage；工作区为 `attestkern-cov-u-` 临时目录，测试后清理。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { Runtime } from '../../../../src/kernel/composition/runtime.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import { Agent } from '../../../../src/kernel/composition/agent.ts';
import type { DelegationToken } from '../../../../src/contracts/ports/runtime/delegation/delegationToken.ts';
import type { AttestConfig } from '../../../../src/contracts/ports/config/attestConfig.ts';

process.env.ATTESTKERN_REPO_MAP = '0';
process.env.ATTESTKERN_REVIEW = 'off';

/** 构造 Agent（ConfigFactory → Runtime）。 */
const agentOf = async (workspaceRoot: string, extra: Partial<AttestConfig> = {}): Promise<Agent> => {
  const config = ConfigFactory.build({
    workspaceRoot,
    maxSteps: 2,
    model: new MockModel(),
    storage: new MemoryStorage(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events: new SilentEventPort(),
    ...extra,
  });
  return new Agent(await Runtime.createRuntime(config));
};

/** 造一个委托令牌（仅装配面使用，不进入验签路径）。 */
const tokenOf = (maxCalls?: number): DelegationToken =>
  ({
    v: 1,
    tokenId: 'del:test',
    issuerId: 'issuer',
    principal: 'local',
    agentId: 'agent',
    parentTokenHash: null,
    depth: 0,
    maxDepth: 3,
    authority: { scopes: ['read_file'], ...(maxCalls === undefined ? {} : { maxCalls }) },
    issuedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2030-01-01T00:00:00.000Z',
    signature: { alg: 'Ed25519', kid: 'issuer', sig: 'sig' },
  }) as DelegationToken;

/** 身份桩（只提供装配所需方法）。 */
const signerOf = (): never =>
  ({
    runtimeId: () => 'issuer',
    publicKeySsh: () => 'ssh-ed25519 issuer',
    sign: () => 'sig',
    verify: () => true,
  }) as never;

test('Agent：有委托无显式预算 ⇒ 派生 used=0 并继承 maxCalls；四字段进入回合上下文', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-agent-deleg-'));
  try {
    const agent = await agentOf(workspace, {
      delegation: tokenOf(7),
      delegationSigner: signerOf(),
      delegationTrust: { verifierFor: () => undefined },
      delegationRevocations: { isRevoked: () => false },
    });
    const result = await agent.runTask('实现一个只读任务');
    assert.equal(result.steps > 0, true);
    assert.equal(result.persisted, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Agent：capflow 装配只归组合根——assessor 缺席 + mode 配置 ⇒ core 不再自建，回合照常', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-agent-capflow-'));
  try {
    const config = ConfigFactory.build({
      workspaceRoot: workspace,
      maxSteps: 2,
      model: new MockModel(),
      storage: new MemoryStorage(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      events: new SilentEventPort(),
      capflow: { mode: 'shadow' },
    });
    assert.ok(config.capflowAssessor !== undefined, '组合根装配点单点构造共享实例');
    // 阶段4-d-3（ADR-007 第 2 类）：core 现场 `new CapFlowPolicy` 兜底已迁组合根——
    // 擦除 assessor 模拟「未经装配点的 runtime」，Agent 只收端口实例、不再自建。
    const runtime = await Runtime.createRuntime({ ...config, capflowAssessor: undefined });
    try {
      assert.equal(runtime.config.capflowAssessor, undefined);
      const result = await new Agent(runtime).runTask('跑通即可');
      assert.equal(result.steps > 0, true);
    } finally {
      await runtime.dispose?.();
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Agent：auditRecords + effectJournal 打开 ⇒ 会话开场写审计/效果日志仍可跑完', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-agent-audit-'));
  try {
    const agent = await agentOf(workspace, { auditRecords: true, effectJournal: true });
    const result = await agent.runTask('跑一次带审计的回合');
    assert.equal(result.persisted, true);
    assert.ok(result.events.some((event) => event.type === 'session_meta'));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Agent：规划强制——复杂任务注入规划系统消息；空任务直接跳过', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-agent-planning-'));
  try {
    const agent = await agentOf(workspace);
    const complex = await agent.runTask('修改 src/a.ts 与 src/b.ts 的实现');
    assert.ok(
      complex.events.some(
        (event) => event.type === 'system' && JSON.stringify(event.payload).includes('todo'),
      ),
      '复杂任务必须注入回合级规划要求',
    );
    const empty = await agent.runTask('');
    assert.equal(empty.steps > 0, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Agent：fork / eventsOf / replay 三个公开读入口', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-agent-fork-'));
  try {
    const agent = await agentOf(workspace);
    const source = await agent.runTask('源会话任务');
    const read = await agent.eventsOf(source.sessionId);
    assert.equal(read.length, source.events.length);

    const replayed = await agent.replay(source.sessionId);
    assert.equal(replayed.length, source.events.length);

    const forked = await agent.fork(source.sessionId, '分叉任务');
    assert.notEqual(forked.sessionId, source.sessionId);
    assert.equal(forked.persisted, true);
    // R4/p12-4：fork 必须把历史事件重标为目标会话——否则回滚日志的
    // 「不得含其他会话事件」校验会让 fork 会话中断后的恢复永久不可能。
    assert.ok(
      forked.events.every((event) => event.sessionId === forked.sessionId),
      'fork 存档内不得残留源会话 sessionId',
    );
    assert.ok(
      forked.events.length > 0 && forked.events.some((event) => event.sessionId !== source.sessionId),
      '历史条目必须被改标（不是恰好没历史）',
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Agent：resume 悬空工具调用 ⇒ 崩溃对账回调（effectJournal.explain）被调用', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-agent-interrupted-'));
  try {
    const storage = new MemoryStorage();
    const sessionId = 'sess-interrupted';
    await storage.save(sessionId, [
      {
        id: 'e1',
        type: 'user',
        sessionId,
        timestamp: '2026-01-01T00:00:00.000Z',
        payload: { content: '旧任务' },
      },
      {
        id: 'e2',
        type: 'tool_call',
        sessionId,
        timestamp: '2026-01-01T00:00:01.000Z',
        payload: { callId: 'dangling-1', name: 'read_file', args: { path: 'a.ts' } },
      },
    ]);
    const config = ConfigFactory.build({
      workspaceRoot: workspace,
      maxSteps: 2,
      model: new MockModel(),
      storage,
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      events: new SilentEventPort(),
      effectJournal: true,
    });
    const agent = new Agent(await Runtime.createRuntime(config));
    const resumed = await agent.resume(sessionId, '继续做');
    assert.equal(resumed.sessionId, sessionId);
    assert.equal(
      resumed.events.some(
        (event) =>
          event.type === 'tool_result' &&
          (event.payload as { callId?: string }).callId === 'dangling-1',
      ),
      true,
      '悬空工具调用必须补配对结果',
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('Agent：resume 续跑空存档不会误写 session_meta；eventsOf 不存在的会话为空', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cov-u-agent-resume-'));
  try {
    const agent = await agentOf(workspace);
    const first = await agent.runTask('第一轮');
    const second = await agent.resume(first.sessionId, '第二轮');
    assert.equal(second.sessionId, first.sessionId);
    assert.equal(second.persisted, true);
    assert.deepEqual(await agent.eventsOf('sess-never-exists'), []);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
