import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { DenyApproval } from '../../src/kernel/adapters/approval/denyApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { ShellTestCommandRunner } from '../../src/kernel/adapters/tool/verify/shellTestCommandRunner.ts';
import { ToolGate } from '../../src/kernel/composition/toolGate.ts';

test('verification starts only with a granted command and a sandbox wrapper', async () => {
  const launches: string[] = [];
  const processRunner = {
    run: async (command: string): Promise<never> => {
      launches.push(command);
      throw new Error('intercepted shell launch');
    },
  };
  const policyOnly = new PassthroughSandbox();
  const wrapped = {
    name: 'test-sandbox',
    check: async () => ({ allowed: true as const }),
    wrapCommand: (command: string) => `wrapped ${command}`,
  };
  const allow = new AutoApproval();
  const deny = new DenyApproval();
  const noIsolation = new ShellTestCommandRunner(policyOnly, new ToolGate({
    approvals: allow, sandbox: policyOnly,
  }), processRunner);
  const noApproval = new ShellTestCommandRunner(wrapped, new ToolGate({
    approvals: deny, sandbox: wrapped,
  }), processRunner);
  await assert.rejects(noIsolation.run('npm test', process.cwd(), 1000, 1000, 's'), /隔离/u);
  await assert.rejects(noApproval.run('npm test', process.cwd(), 1000, 1000, 's'));
  assert.deepEqual(launches, []);

  const approved = new ShellTestCommandRunner(wrapped, new ToolGate({
    approvals: allow, sandbox: wrapped,
  }), processRunner);
  const abort = new AbortController();
  abort.abort(new Error('verification cancelled'));
  await assert.rejects(approved.run('npm test', process.cwd(), 1000, 1000, 's', abort.signal),
    /verification cancelled/u);
  assert.deepEqual(launches, []);
  await assert.rejects(approved.run('npm test', process.cwd(), 1000, 1000, 's'), /intercepted/u);
  assert.deepEqual(launches, ['wrapped npm test']);
});
