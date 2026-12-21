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

process.stdout.write(JSON.stringify({
  defaultSteps: defaults.maxSteps,
  configuredSteps: embedded.maxSteps,
  explicitSteps: explicit.maxSteps,
}));
