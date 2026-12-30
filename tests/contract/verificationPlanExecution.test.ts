import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { onTestFinished, test } from 'vitest';
import { AttestKernel, MemoryStorage, MockModel, PolicySandbox } from '../../src/index.ts';
import type { SandboxPort } from '../../src/index.ts';

const setup = async (mode: 'normal' | 'deny' | 'partial' | 'exhausted' | 'disabled' | 'change' | 'retry' = 'normal') => {
  const parent = await mkdtemp(join(tmpdir(), 'host-plan-'));
  const root = join(parent, 'root');
  const paths = ['left/index.cjs', 'right/index.cjs'];
  const dispatched: string[] = [];
  const approvals: string[] = [];
  const attempts: string[] = [];
  onTestFinished(() => rm(parent, { recursive: true, force: true }));
  for (const path of paths) {
    const name = path.split('/')[0]!;
    const cwd = join(root, name);
    await mkdir(cwd, { recursive: true });
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ scripts: { test: 'node --test verify.cjs' } }));
    await writeFile(join(cwd, 'package-lock.json'), '{}');
    await writeFile(join(root, path), 'module.exports = 42');
    await writeFile(join(cwd, 'verify.cjs'), "require('node:test').test('check',()=>require('node:assert/strict').equal(require('./index.cjs'),42))");
  }
  const sandbox = (workspaceRoot: string): SandboxPort => ({
    name: 'fixed-node-fixture',
    rescope: sandbox,
    isolationEvidence: () => ({ workspaceRoot, platform: process.platform, backend: 'fixed-node-fixture', policyVersion: 'tests',
      expiresAtMs: Number.MAX_SAFE_INTEGER, axes: {} }),
    check: async action => action.kind === 'command' && action.target === 'npm test'
      ? { allowed: true } : new PolicySandbox({ workspaceRoot }).check(action),
    wrapCommand: (input, cwd) => {
      assert.equal(input, 'npm test');
      assert.equal(cwd, workspaceRoot);
      const name = basename(cwd);
      assert.ok(name === 'left' || name === 'right');
      dispatched.push(name);
      return 'node --test --test-reporter=tap --test-reporter-destination=stdout ' +
        '--test-reporter=tap --test-reporter-destination=../../' + name + '.tap verify.cjs';
    },
  });
  const kernel = await AttestKernel.create({
    workspaceRoot: root, model: new MockModel(), storage: new MemoryStorage(), workbench: false, receipts: false, telemetry: false,
    sandbox: sandbox(root), minimumIsolation: { trust: 'trusted', policyVersion: 'tests', required: [] },
    approvals: { name: 'explicit-test', decide: async request => {
      approvals.push(String(request.args?.['directory']));
      assert.match(String(request.args?.['planId']), /^[a-f0-9]{64}$/);
      if (mode === 'change') await writeFile(join(root, paths[0]!), 'module.exports = 42;');
      return request.toolName === 'shell' && request.args?.['command'] === 'npm test'
        && !(mode === 'deny' && approvals.length === 2) ? 'allow' : 'deny';
    } },
    config: { selfVerify: { enabled: mode !== 'disabled', maxRunsPerSession: mode === 'exhausted' ? 1 : 4,
      ...(mode === 'retry' && { cooldownMs: 0, maxOutputBytes: 100_000, timeoutMs: 20_000 }),
      reporter: { begin: request => {
        attempts.push(request.attemptId);
        const name = basename(request.workspaceRoot);
        return {
          read: () => {
            const tap = readFileSync(join(parent, name + '.tap'), 'utf8');
            assert.match(tap, /^# pass 1\r?$/m);
            assert.match(tap, /^# fail 0\r?$/m);
            if (mode === 'retry' && attempts.length === 2) return { total: 2, passed: 1, failed: 1 };
            return { total: 1, passed: 1, failed: 0, coveredPaths: [mode === 'partial' ? paths[0]! : name + '/index.cjs'] };
          },
          close: () => {},
        };
      } },
    } },
  });
  onTestFinished(() => kernel.close());
  const plan = kernel.planVerification(paths);
  assert.deepEqual(plan.checks.map(item => item.directory), ['left', 'right']);
  const observation = await kernel.verification.inspectWorkspace();
  assert.equal(observation.scope, 'workspace');
  assert.ok(plan.planId && observation.revision);
  const request = { planId: plan.planId, revision: observation.revision, paths };
  return { kernel, request, dispatched, approvals, attempts, root };
};

test('SDK 两个目录逐项审批、真实执行、同版汇总，拒绝重复充数和旧版错读', async () => {
  const { kernel, request, dispatched, approvals, attempts } = await setup();
  assert.deepEqual(dispatched, []);
  const execution = kernel.verification.execute('s', { ...request, environment: { required: true, currentId: () => 'b'.repeat(64) } });
  await assert.rejects(kernel.verification.execute('s', request), { code: 'CONFLICT' });
  await assert.rejects(kernel.runTask('do not interleave', undefined, undefined, 's'), { code: 'SESSION_BUSY' });
  await assert.rejects(kernel.resume('s', 'pending'), { code: 'SESSION_BUSY' });
  await assert.rejects(kernel.resumeSuspended('s', []), { code: 'SESSION_BUSY' });
  const result = await execution;
  assert.equal(result.state, 'passed', JSON.stringify(result));
  assert.equal(result.schemaVersion, 2);
  assert.equal(result.completedChecks, 2);
  assert.equal(result.requiredChecks, 2);
  assert.equal(result.revision, request.revision);
  assert.equal(result.environmentId, 'b'.repeat(64));
  const review = {
    schemaVersion: 1, state: 'completed', coverage: 'complete', required: true, findings: 0, blocking: 0,
    reason: 'reviewed-patch', revision: request.revision, coverageId: result.coverageId!, patchId: 'a'.repeat(64),
  } as const;
  const confirmed = (verification: unknown, coverageId = review.coverageId) => kernel.deliveryReport({
    persisted: true, sessionId: 's', steps: 1, events: [], review: { ...review, coverageId },
    verification: verification as typeof result,
  }, { verification: true, review: true }).deliverable;
  assert.equal(confirmed(result), true);
  assert.equal(confirmed(result, 'a'.repeat(64)), false);
  assert.deepEqual(dispatched, ['left', 'right']);
  assert.deepEqual(approvals, ['left', 'right']);
  assert.equal(new Set(attempts).size, 2);
  assert.deepEqual(await kernel.verification.pending('s'), []);
  const [left, right] = result.checks!;
  assert.equal(confirmed(left!.verification, left!.verification.coverageId!), false);
  for (const altered of [
    { schemaVersion: 1 }, { revision: 'c'.repeat(64) }, { requiredChecks: 1 }, { completedChecks: 1 },
    { checks: [left] }, { checks: [left, left] }, { planId: 'c'.repeat(64) },
    { checks: [left], requiredChecks: 1, completedChecks: 1 }, { coverageId: 'e'.repeat(64) },
    { checks: [left, { ...right, directory: '../escape' }] },
    { checks: [left, { ...right, directory: left!.directory }] },
    { checks: [left, { ...right, verification: { ...right!.verification, attemptId: left!.verification.attemptId } }] },
  ]) assert.equal(confirmed({ ...result, ...altered }), false);
}, 30_000);

test('上次第二项失败后先复验该目录，再在本次计划中重新执行另一项', async () => {
  const { kernel, request, dispatched, attempts } = await setup('retry');
  assert.equal((await kernel.verification.execute('s', request)).state, 'failed');
  const retried = await kernel.verification.execute('s', request);
  assert.equal(retried.state, 'passed', JSON.stringify(retried));
  assert.deepEqual(dispatched, ['left', 'right', 'right', 'left']);
  assert.equal(new Set(attempts).size, 4);
  assert.equal((await kernel.verification.execute('s', request)).reason, 'budget-exhausted');
}, 30_000);

for (const mode of ['partial', 'deny', 'exhausted', 'change'] as const) {
  test('多目录核验不完整必须拒绝 ' + mode, async () => {
    const { kernel, request, dispatched } = await setup(mode);
    const report = await kernel.verification.execute('a', request);
    assert.notEqual(report.state, 'passed');
    assert.equal(report.completedChecks, mode === 'change' ? 0 : 1, JSON.stringify(report));
    assert.equal(report.reason, { partial: 'unproven-path-coverage', deny: 'denied',
      exhausted: 'budget-exhausted', change: 'changed-before-dispatch' }[mode]);
    assert.equal(dispatched.length, mode === 'partial' ? 2 : mode === 'change' ? 0 : 1);
  }, 30_000);
}

test('预览与派发之间核对版本、缺口、环境、取消与关闭前置条件', async () => {
  const { kernel, request, approvals, root } = await setup();
  await assert.rejects(kernel.verification.execute('', request), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(kernel.verification.execute('s', request, AbortSignal.abort()));
  assert.equal((await kernel.verification.execute('s', { ...request, planId: 'other' })).reason, 'plan-changed');
  const invalid = ['../file'];
  assert.equal((await kernel.verification.execute('s', { ...request, paths: invalid,
    planId: kernel.planVerification(invalid).planId! })).reason, 'plan-gaps');
  for (const currentId of [() => undefined, () => 'untrusted', () => assert.fail('host not ready')]) {
    assert.equal((await kernel.verification.execute('s', { ...request, environment: { required: true, currentId } })).reason,
      'environment-unverified');
  }
  await writeFile(join(root, request.paths[0]!), 'changed');
  assert.equal((await kernel.verification.execute('s', request)).state, 'stale');
  assert.deepEqual(approvals, []);
  await kernel.close();
  await assert.rejects(kernel.verification.execute('s', request), { code: 'NOT_READY' });
});

test('派发前取消不会占额，关闭内核也会撤销排队中的核验', async () => {
  const { kernel, request, dispatched, attempts } = await setup();
  const first = kernel.verification.execute('s', request);
  kernel.cancel('user', 'other');
  kernel.cancel('user', 's');
  await assert.rejects(first, { name: 'AbortError' });
  assert.deepEqual(await kernel.verification.pending('s'), []);
  const next = kernel.verification.execute('s', request);
  const stopped = assert.rejects(next, { name: 'AbortError' });
  await Promise.all([kernel.close(), stopped]);
  assert.deepEqual(dispatched, []);
  assert.deepEqual(attempts, []);
  assert.equal(kernel.shutdownReport().steps.drain, 'complete');
});

test('审批前后及报告返回后环境必须一致，过期报告不继续执行第二包', async () => {
  const { kernel, request, dispatched } = await setup();
  for (const change of [2, 3]) {
    let reads = 0;
    const result = await kernel.verification.execute('s' + change, {
      ...request,
      environment: { required: true, currentId: () => (++reads < change ? 'a' : 'b').repeat(64) },
    });
    assert.equal(result.state, 'stale');
    assert.equal(result.reason, change === 2 ? 'changed-before-dispatch' : 'environment-changed');
    assert.equal(result.completedChecks, 0);
    assert.deepEqual(dispatched, change === 2 ? [] : ['left']);
  }
}, 30_000);

test('关闭自验后不自动运行目录建议', async () => {
  const { kernel, request, approvals } = await setup('disabled');
  await assert.rejects(kernel.verification.execute('s', request), { code: 'NOT_CONFIGURED' });
  assert.deepEqual(approvals, []);
});
