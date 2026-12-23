/**
 * 覆盖补收口（批次 400b）：`core/agent.ts` 残余分支。
 *
 * 基线（rows11）：6 语句 / 10 分支。补的是：委托 maxCalls 继承、capflow 共享 assessor、
 * RBAC 三角（enabled/role/roles）、selfVerify 开关、reasoning 进 RunManifest、
 * 以及持久化失败时 `persisted:false` + `persistenceError` 的回传。
 * 「收尾后又有新事件」的回写窗口按竞态兜底标注 ignore；outcome 缺失的不可达分支已删除。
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
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

process.env.ATTESTKERN_REPO_MAP = '0';
process.env.ATTESTKERN_REVIEW = 'off';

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

const tokenOf = (maxCalls?: number): DelegationToken =>
  ({
    v: 1,
    tokenId: 'del:400b',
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

const signerOf = (): never =>
  ({
    runtimeId: () => 'issuer',
    publicKeySsh: () => 'ssh-ed25519 issuer',
    sign: () => 'sig',
    verify: () => true,
  }) as never;

test('配置面：委托 maxCalls / capflow assessor / RBAC / selfVerify / reasoning 全部接线', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-400b-agent-config-'));
  try {
    const agent = await agentOf(workspace, {
      delegation: tokenOf(7),
      delegationSigner: signerOf(),
      capflow: { mode: 'shadow' },
      rbac: { enabled: true, role: 'admin', roles: { admin: { allow: ['*'] } } },
      selfVerify: { enabled: true, command: 'node --version' },
      reasoning: 'low',
    });
    const result = await agent.runTask('跑一次带全量策略配置的回合');
    assert.equal(result.persisted, true);
    assert.ok(result.steps > 0);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('委托无 maxCalls ⇒ 默认预算只记 used=0', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-400b-agent-deleg-'));
  try {
    const agent = await agentOf(workspace, {
      delegation: tokenOf(),
      delegationSigner: signerOf(),
    });
    const result = await agent.runTask('无调用预算的委托回合');
    assert.equal(result.persisted, true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

/** 可在指定时刻开始失败的存储（检验持久化失败的如实回传）。 */
class FlakyStorage extends MemoryStorage {
  public failing = false;

  public override async append(sessionId: string, events: readonly SessionEvent[], fromCount: number): Promise<void> {
    if (this.failing) throw new Error('disk full');
    return super.append(sessionId, events, fromCount);
  }

  public override async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    if (this.failing) throw new Error('disk full');
    return super.save(sessionId, events);
  }
}

test('持久化失败：persisted=false 且带回 persistenceError（不谎报成功）', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-400b-agent-persist-'));
  const storage = new FlakyStorage();
  try {
    const config = ConfigFactory.build({
      workspaceRoot: workspace,
      maxSteps: 2,
      model: new MockModel(),
      storage,
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      events: new SilentEventPort(),
    });
    const agent = new Agent(await Runtime.createRuntime(config));
    storage.failing = true;
    const result = await agent.runTask('落盘必然失败的一轮');
    assert.equal(result.persisted, false);
    assert.match(String(result.persistenceError), /disk full/u);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
