import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { onTestFinished } from 'vitest';
import { AttestKernel, MemoryStorage, MockModel, PolicySandbox, type SandboxPort } from '../../src/index.ts';
import type { AuthZenPolicyConfig } from '../../src/governance.ts';

export const setup = async (mode: 'normal' | 'deny' | 'partial' | 'exhausted' | 'disabled' | 'change' | 'retry' = 'normal',
  approveWrite?: (path: string) => Promise<'allow' | 'deny'>,
  organization?: (parent: string) => AuthZenPolicyConfig) => {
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
      if (approveWrite && request.toolName === 'write_file') return approveWrite(String(request.args?.['path']));
      approvals.push(String(request.args?.['directory']));
      assert.match(String(request.args?.['planId']), /^[a-f0-9]{64}$/);
      if (mode === 'change') await writeFile(join(root, paths[0]!), 'module.exports = 42;');
      return request.toolName === 'shell' && request.args?.['command'] === 'npm test'
        && !(mode === 'deny' && approvals.length === 2) ? 'allow' : 'deny';
    } },
    config: { ...(organization && { authZenPolicy: organization(parent), auditRecords: true }),
      selfVerify: { enabled: mode !== 'disabled', maxRunsPerSession: mode === 'exhausted' ? 1 : 4,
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
