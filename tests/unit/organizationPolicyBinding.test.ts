import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';
import { AutoApproval, MemoryStorage, MockModel, PassthroughSandbox } from '../../src/index.ts';
import { PolicySnapshotBuilder, type AuthZenPolicyConfig, type PolicySnapshot } from '../../src/governance.ts';
import type { AuditEventPayload } from '../../src/receipts.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { SubagentRuntimeFactory } from '../../src/kernel/composition/subagentRuntimeFactory.ts';
import { CachedApproval } from '../../src/kernel/adapters/approval/cachedApproval.ts';
import { ToolGate } from '../../src/kernel/composition/toolGate.ts';
import { AgentPolicyInstaller } from '../../src/kernel/security/install/agentPolicyInstaller.ts';
import { metadata, policy } from '../fixtures/organizationPolicy.ts';
import { OrganizationPolicyRegistry } from '../../src/kernel/security/install/organizationPolicyRegistry.ts';
import { RunManifestBuilder } from '../../src/kernel/core/runManifestBuilder.ts';
import { AgentResumeGate } from '../../src/kernel/core/agent/agentResumeGate.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const roots: string[] = [];
const workspace = async () => {
  const root = await mkdtemp(join(tmpdir(), 'organization-policy-'));
  roots.push(root);
  return root;
};
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

test('组织外部决策未匹配时，即使返回 permit 也不能放行', async () => {
  const workspaceRoot = await workspace();
  const config = policy(workspaceRoot);
  const evaluator = new AgentPolicyInstaller((_field, path) => path).install({
    workspaceRoot, auditRecords: true, authZenPolicy: { ...config, decisionPort: {
      evaluate: () => ({ decision: 'permit', status: 'not-applicable', policyHash: metadata().contentHash,
        policyVersion: 'r1', reasons: [] }),
    } },
  }, {}).resolved.authZenEvaluator!;
  await assert.rejects(async () => evaluator.decide({
    subject: { id: 'operator', roles: ['operator'] }, action: { name: 'read' },
    resource: { type: 'sample', id: 'test' }, context: { requestId: 'test', timestamp: '2026-12-30T00:00:00Z' },
  }));
});

const runtime = (root: string, authZenPolicy: AuthZenPolicyConfig, auditRecords = true) => ConfigFactory.build({
  workspaceRoot: root, model: new MockModel(), storage: new MemoryStorage(), auditRecords, authZenPolicy, maxSteps: 3,
});
test('R39-2：组织策略启动拒绝伪造来源、过期、摘要冲突、无审计和加载异常', async () => {
  const root = await workspace();
  const first = policy(root);
  runtime(root, first);
  const invalid = { code: 'CONFIG_ERROR' };
  assert.throws(() => runtime(root, policy(root, { ...metadata(), contentHash: 'b'.repeat(64) })), invalid);
  assert.throws(() => runtime(root, first, false), invalid);
  assert.throws(() => runtime(root, { ...first, mode: 'evaluate-only' }), invalid);
  assert.throws(() => runtime(root, { ...first, expectedPolicyHash: 'b'.repeat(64) }), invalid);
  for (const patch of [{ source: 'workspace' }, { source: undefined }, { expiresAt: 1 }, { token: 'secret' }, { version: '/bad' }]) {
    assert.throws(() => runtime(root, policy(root, { ...metadata(), ...patch } as ReturnType<typeof metadata>)), invalid);
  }
  assert.throws(() => runtime(root, { ...first, organization: {
    ...first.organization!, load: () => { throw new Error('sensitive-field'); },
  } }), error => !String(error).includes('sensitive-field') && String(error).includes('authZenPolicy'));
});

test('R39-2：拒绝相对登记目录、目录联结和被替换成目录的登记文件', async () => {
  const root = await workspace();
  const registry = new OrganizationPolicyRegistry();
  const pins = join(root, 'pins');
  const invalid = { code: 'CONFIG_ERROR' };
  assert.throws(() => registry.bind('relative', metadata()), invalid);
  registry.bind(pins, metadata());
  const alias = join(root, 'alias');
  await symlink(pins, alias, 'junction');
  assert.throws(() => registry.bind(alias, metadata()), invalid);
  const file = join(pins, (await readdir(pins))[0]!);
  await rm(file);
  await mkdir(file);
  assert.throws(() => registry.bind(pins, metadata()), invalid);
});

test('R39-4：两个并发父子运行时保留各自的发布引用', async () => {
  const root = await workspace();
  const factory = new SubagentRuntimeFactory();
  await Promise.all(['r1', 'r2'].map(async version => {
    const parent = runtime(root, policy(root, metadata(version)));
    const { model, tools, storage, events, sandbox, approvals, escalation, elevatedSandbox, spill, spiller,
      maxSteps, longTermMemory, goalMaxIterations, auditRecords } = parent;
    const child = factory.build({
      model, tools, storage, events, sandbox, approvals, escalation, elevatedSandbox, spill, spiller,
      maxSteps, longTermMemory, goalMaxIterations, auditRecords,
      workspaceRoot: join(root, version), authZenPolicy: parent.authZenEvaluator,
    }, parent.tools, parent.events, 2);
    assert.equal(child.config.authZenEvaluator, parent.authZenEvaluator);
    const result = await factory.createAgent(child).runTask('你好');
    const records = result.events.filter(e => e.type === 'audit').map(e => (e.payload as AuditEventPayload).record);
    const snapshot = records.find(r => r.kind === 'policy_snapshot')!.snapshot;
    assert.deepEqual(PolicySnapshotBuilder.originOf(snapshot), metadata(version));
  }));
});

test('R39-5：上一版 v1 原始摘要仍可核对，来源未知。新快照字段顺序不影响摘要', async () => {
  // 从 64df04b1 构建的 dist/kernel/governance/policySnapshotBuilder.js 生成。
  const legacy = JSON.parse(await readFile(new URL('../fixtures/policy/snapshot-v1.json', import.meta.url), 'utf8')) as PolicySnapshot;
  assert.equal(PolicySnapshotBuilder.originOf(legacy), 'unknown');
  assert.throws(() => PolicySnapshotBuilder.originOf({ ...legacy, snapshotHash: '0'.repeat(64) }), { code: 'INVALID_ARGUMENT' });
  const input = {
    approval: 'deny', sandbox: 'PolicySandbox', rbac: { enabled: false }, promptInjectionGuard: 'shadow',
    provenanceGuard: 'off', intentPolicy: 'shadow', selfVerify: false, memoryTrustedOnly: false,
    planMode: false, exposureMode: 'plan', tools: ['shell'],
  };
  assert.deepEqual(PolicySnapshotBuilder.build(input), legacy);
  assert.throws(() => PolicySnapshotBuilder.build({ ...input, origin: { ...metadata(), expiresAt: 0 } }),
    { code: 'CONFIG_ERROR' });
  const local = PolicySnapshotBuilder.build({ ...input, origin: { source: 'local' } });
  assert.deepEqual(PolicySnapshotBuilder.originOf(local), { source: 'local' });
  const original = PolicySnapshotBuilder.build({ ...input, origin: metadata() });
  const { version, source, expiresAt, id, contentHash } = metadata();
  const reordered = PolicySnapshotBuilder.build({ ...input, origin: { version, source, expiresAt, id, contentHash } });
  assert.equal(original.snapshotHash, reordered.snapshotHash);
  const audit = (snapshot: PolicySnapshot): SessionEvent => ({
    id: 'audit', sessionId: 's', type: 'audit', timestamp: '2026-12-30T00:00:00Z',
    payload: { record: { kind: 'policy_snapshot', snapshot } },
  });
  RunManifestBuilder.assertOrganization([audit(legacy), audit(local)], undefined);
  RunManifestBuilder.assertOrganization([audit(original)], metadata('r2'));
  assert.throws(() => RunManifestBuilder.assertOrganization([audit({ ...original, origin: { source: 'local' } })], undefined),
    { code: 'PERMISSION_DENIED' });
  assert.throws(() => RunManifestBuilder.assertOrganization([audit({ ...original, origin: undefined })], metadata()),
    { code: 'PERMISSION_DENIED' });
});

test('R39：恢复时必须取挂起之前的快照，不能借用后来补入的策略', () => {
  const event = (type: SessionEvent['type'], payload: SessionEvent['payload']): SessionEvent =>
    ({ type, payload, timestamp: new Date().toISOString(), seq: 1, sessionId: 'p', id: type });
  const current = { hash: 'a'.repeat(64), managed: true };
  const approved = [{ requestId: 'r', action: 'approve' as const, resumeToken: 't' }];
  const meta = event('session_meta', { manifest: { policySnapshotHash: current.hash } });
  const pending = event('turn_interrupted', { pendingRequests: [null, {}, { requestId: 'other' }, { requestId: 'r' }] });
  const damaged = event('turn_interrupted', { pendingRequests: null });
  AgentResumeGate.assertPolicy([meta, pending, damaged], approved, current);
  assert.throws(() => AgentResumeGate.assertPolicy([pending, meta], approved, current), { code: 'RESUME_INVALID' });
  assert.throws(() => AgentResumeGate.assertPolicy([meta, damaged], approved, current), { code: 'RESUME_INVALID' });
  assert.throws(() => RunManifestBuilder.assertOrganization([event('effect', { kind: 'subagent-handoff' })], metadata()),
    { code: 'PERMISSION_DENIED' });
});

test('R39：父级集成与子任务交接均按组织绑定，缺失和损坏来源不能降为本地', () => {
  for (const kind of ['parent-integration', 'subagent-handoff']) {
    const effect = (reference: unknown): SessionEvent => ({
      id: kind, type: 'effect', sessionId: 's', timestamp: '2026-12-30T00:00:00Z',
      payload: kind === 'parent-integration' ? { kind, organization: reference } : { kind, handoff: { policy: reference } },
    });
    const history = [effect(metadata()), effect({ source: 'local' })];
    RunManifestBuilder.assertOrganization([effect({ source: 'local' })], undefined);
    RunManifestBuilder.assertOrganization(history, metadata('r2'));
    assert.throws(() => RunManifestBuilder.assertOrganization(history, undefined), { code: 'PERMISSION_DENIED' });
    assert.throws(() => RunManifestBuilder.assertOrganization(history, { ...metadata(), id: 'other' }), { code: 'PERMISSION_DENIED' });
    for (const malformed of [undefined, null, { id: 'ops' }, { ...metadata(), source: 'local' }]) {
      assert.throws(() => RunManifestBuilder.assertOrganization([effect(malformed)], metadata()), { code: 'PERMISSION_DENIED' });
    }
  }
});

test('R39：发布切换隔离同一会话的审批缓存，审批等待期间撤权会阻断工具', async () => {
  const root = await workspace();
  let queries = 0;
  let active = true;
  const approvals = new CachedApproval({ name: 'confirm', decide: async () => {
    queries++;
    if (queries > 1) active = false;
    return 'allow';
  } });
  const gate = (version: string) => new ToolGate({ approvals, sandbox: new PassthroughSandbox(),
    authZenPolicy: runtime(root, policy(root, metadata(version), () => active)).authZenEvaluator });
  const call = { id: 'c1', name: 'read_file', arguments: { path: 'x' } };
  assert.equal(await gate('r1').gate(call, 's'), undefined);
  await assert.rejects(gate('r2').gate({ ...call, id: 'c2' }, 's'), { code: 'PERMISSION_DENIED' });
  assert.equal(queries, 2);
});

test('R39：动态检查时限、策略裁决版本及撤销服务故障，错误不含敏感原因', async () => {
  const root = await workspace();
  let time = 1;
  let failed = false;
  const installer = new AgentPolicyInstaller((_field, path) => path, {
    now: () => time, registry: new OrganizationPolicyRegistry(),
  });
  const managed = policy(root, metadata(), () => {
    if (failed) throw new Error('sensitive-field');
    return true;
  });
  const { authZenEvaluator } = installer.install({
    workspaceRoot: root, auditRecords: true, authZenPolicy: { ...managed, decisionPort: policy(root, metadata('r2')).decisionPort },
  }, {}).resolved;
  const gate = new ToolGate({ approvals: new AutoApproval(), sandbox: new PassthroughSandbox(), authZenPolicy: authZenEvaluator });
  const denied = await gate.gate({ id: '1', name: 'read_file', arguments: { path: 'one' } }, 's');
  assert.equal(denied?.ok, false);
  assert.ok(!denied?.error?.includes('sensitive-field'));
  failed = true;
  assert.throws(() => gate.assertCurrent(), { code: 'PERMISSION_DENIED' });
  failed = false;
  time = metadata().expiresAt;
  assert.throws(() => gate.assertCurrent(), { code: 'PERMISSION_DENIED' });
});
