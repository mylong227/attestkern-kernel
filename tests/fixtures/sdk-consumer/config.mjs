import assert from 'node:assert/strict';
import {
  AttestError, AttestKernel, ConfigFactory, DenyApproval, ErrorCode, MemoryStorage,
  MockModel, PassthroughSandbox, SilentEventPort,
} from '@attestkern/kernel';

const host = () => ({
  workspaceRoot: process.cwd(),
  model: new MockModel(),
  storage: new MemoryStorage(),
  events: new SilentEventPort(),
  approvals: new DenyApproval(),
  sandbox: new PassthroughSandbox(),
});

const resolveConfig = async (config, maxSteps) => {
  const { events, ...ports } = host();
  const kernel = await AttestKernel.create({
    ...ports,
    maxSteps,
    config: { ...config, events },
    receipts: false,
    telemetry: false,
  });
  try {
    return kernel.config;
  } finally {
    await kernel.close();
  }
};

const defaults = await resolveConfig({});
assert.equal(defaults.auditRecords, true);
assert.equal(defaults.effectJournal, true);
assert.equal(defaults.ctaMode, 'shadow');

const overrides = {
  maxSteps: 7,
  longTermMemoryScope: '  team-a  ',
  costBudgetSoftRatio: 1,
  modelRetryMaxAttempts: 1,
  turnCostEnvelopeUsd: 1.25,
  auditRecords: false,
  effectJournal: false,
  ctaMode: 'off',
};
const direct = ConfigFactory.build({ ...host(), ...overrides });
const embedded = await resolveConfig(overrides);
for (const resolved of [direct, embedded]) {
  assert.equal(resolved.maxSteps, 7);
  assert.equal(resolved.longTermMemoryScope, 'team-a');
  assert.equal(resolved.turnCostEnvelopeUsd, 1.25);
  assert.equal(resolved.auditRecords, false);
  assert.equal(resolved.effectJournal, false);
  assert.equal(resolved.ctaMode, 'off');
}
const explicit = await resolveConfig(overrides, 0);

const configError = (error) => error instanceof AttestError && error.code === ErrorCode.CONFIG_ERROR;
assert.throws(() => ConfigFactory.build({ ...host(), maxSteps: 1, longTermMemoryScope: ' ' }), configError);
for (const invalid of [
  { unknownKey: true },
  { unknownKey: undefined },
  { ['__proto__']: {} },
  { constructor: false },
  { ['max_steps']: 1 },
  { [Symbol('hidden')]: true },
  { promptInjectionGuardWeakPolicy: 'ignore' },
  { promptInjectionGuardThresholds: { file: 0 } },
  { promptInjectionGuardThresholds: { other: 1 } },
  { ctaStepUp: {} },
  { model: 'mock' },
  { costBudgetUsd: '-1' },
  { costBudgetUsd: NaN },
  { approvalCacheMaxEntries: 0 },
  { subagentConcurrency: -1 },
  { riskAcknowledgement: true },
  { capflow: { mode: 'disable' } },
  { permission: { defaultDecision: 'unknown' } },
  { ssrfPolicy: { networkEgress: { allowedHosts: [], mode: 'proxy' } } },
  { ssrfPolicy: { networkEgress: { allowedHosts: [], allowedPorts: [65536] } } },
  { ssrfPolicy: { networkEgress: { allowedHosts: [], blockPrivateRange: true } } },
  { authZenPolicy: { mode: 'ignore', decisionPort: { evaluate() {} }, expectedPolicyHash: 'a'.repeat(64) } },
  { mcpServers: [{ name: 'both', command: 'local', url: 'https://example.invalid' }] },
  { skillRegistry: {} },
  { ctaMode: 'ignore' },
  { auditRecords: 'false' },
  { approvalSuspend: null },
  { maxSteps: -1 },
  { maxSteps: 1.5 },
  { planMode: 'false' },
  { promptInjectionGuard: 'disable' },
  { modelRetry: 'false' },
  { limits: { http: { maxConnections: 0 } } },
  { limits: { http: { maxBodyBytes: 1023 } } },
  { limits: { preview: { maxConnections: 100001 } } },
  { rbac: { enabled: true, role: 'unknown', extra: true } },
  { longTermMemoryScope: ' ' },
  { costBudgetSoftRatio: '0.5' },
  { costBudgetSoftRatio: 0 },
  { costBudgetSoftRatio: 1.01 },
  { costBudgetOnExceed: 'ignore' },
  { modelRetryMaxAttempts: 0 },
  { modelRetryBaseDelayMs: Number.MAX_SAFE_INTEGER },
]) {
  await assert.rejects(resolveConfig(invalid), configError, JSON.stringify(invalid));
}

for (const config of [null, false, [], 'bad']) {
  await assert.rejects(AttestKernel.create({ ...host(), config }), configError);
}
await assert.rejects(resolveConfig({}, null), configError);
const injected = host();
const sandboxCalls = [];
const check = injected.sandbox.check.bind(injected.sandbox);
injected.sandbox.check = async (action) => {
  sandboxCalls.push(action);
  return check(action);
};
const kernel = await AttestKernel.create({ config: injected, receipts: false, telemetry: false });
try {
  assert.equal(kernel.config.storage, injected.storage);
  const read = { kind: 'file_read', target: injected.workspaceRoot };
  assert.equal((await kernel.config.sandbox.check(read)).allowed, true);
  assert.equal((await kernel.config.sandbox.check({ kind: 'command', target: 'echo probe' })).allowed, false);
  assert.deepEqual(sandboxCalls, [read], '读取委派给注入实例，隔离证据不足时命令在委派前被拒绝');
  assert.equal(kernel.config.approvals, injected.approvals);
} finally {
  await kernel.close();
}

process.stdout.write(JSON.stringify({
  defaultSteps: defaults.maxSteps,
  configuredSteps: embedded.maxSteps,
  explicitSteps: explicit.maxSteps,
}));
