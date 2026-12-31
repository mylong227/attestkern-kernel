import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { DenyApproval, MemoryStorage, MockModel, PolicySandbox } from '../../src/index.ts';
import { TurnDiffTracker } from '../../src/kernel/core/turnDiffTracker.ts';
import { Runtime } from '../../src/kernel/composition/runtime.ts';
import { Agent } from '../../src/kernel/composition/agent.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';

test.each([true, false])('长任务按真实命令验证一次，有文件写入 %s', async changed => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'agent-verification-'));
  try {
    const storage = new MemoryStorage();
    const tracker = new TurnDiffTracker();
    const config = ConfigFactory.build({
      workspaceRoot, maxSteps: 2, events: new SilentEventPort(), storage, approvals: new DenyApproval(),
      model: { name: 'done', generate: async () => {
        if (changed && !tracker.hasBaseline('proof', 'index.ts')) {
          tracker.recordBaseline('proof', 'index.ts', null);
          await writeFile(join(workspaceRoot, 'index.ts'), 'export {};');
          tracker.noteWrite('proof', 'index.ts', 'export {};');
        }
        return { text: '已完成本次核对。' };
      } },
      sandbox: new PolicySandbox({ workspaceRoot }),
    });
    const runtime = await Runtime.createRuntime(config);
    try {
      const actual: string[] = [];
      const agent = new Agent({
        ...runtime, turnDiff: tracker,
        envSnapshot: { ATTESTKERN_LONG_HORIZON: '1', ATTESTKERN_LONG_HORIZON_VERIFY: 'npm test' },
        verificationRunner: {
          run: async (command, cwd, _timeout, _bytes, owner, _signal, attemptId) => {
            assert.equal(owner, 'proof');
            assert.equal(cwd, workspaceRoot);
            assert.equal(command, 'npm test');
            assert.ok(attemptId);
            actual.push(attemptId);
            return { attemptId, output: '', timedOut: false, exitCode: 0,
              confirmedTests: { total: 1, passed: 1, failed: 0, ...(changed && { coveredPaths: ['index.ts'] }) } };
          },
        },
      });
      const result = await agent.runTask('核对任务', undefined, undefined, 'proof');
      assert.equal(actual.length, 1, JSON.stringify(result.verification));
      assert.equal(result.verification?.attemptId, actual[0]);
      assert.equal(result.verification?.state, 'passed', JSON.stringify(result.verification));
      if (changed) assert.equal(result.verification?.completedChecks, 1);
      assert.equal(result.persisted, true);
    } finally {
      await runtime.dispose?.();
    }
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

for (const custom of [true, false]) {
  test('候选验证使用真实运行时，普通会话不会自动执行候选命令 ' + String(custom), async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'runtime-policy-'));
    try {
      const model = new MockModel();
      const config = ConfigFactory.build({
        workspaceRoot, model, maxSteps: 1, approvals: new DenyApproval(), storage: new MemoryStorage(),
        sandbox: new PolicySandbox({ workspaceRoot }), events: new SilentEventPort(),
        tools: { name: 'none', list: () => [], execute: async () => assert.fail() },
        evolutionRlvr: { enabled: true, verifyCommand: 'npm test', autoRun: false, maxCandidates: 1 },
        ...(custom && { selfVerify: {
          enabled: true, command: 'npm test', maxRunsPerSession: 2, cooldownMs: 0,
          timeoutMs: 2000, maxOutputBytes: 4096,
        } }),
      });
      const runtime = await Runtime.createRuntime(config);
      try {
        assert.ok(runtime.evolutionCycle);
        assert.equal(runtime.evolution?.autoRun, false);
        const result = await runtime.evolutionCycle('session');
        assert.deepEqual(result, []);
      } finally {
        await runtime.dispose?.();
        await Runtime.stopEgress(config);
      }
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  }, 15_000);
}
