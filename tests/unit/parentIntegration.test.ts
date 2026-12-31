import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import type { AttestRuntime } from '../../src/contracts/ports/composition/attestRuntime.ts';
import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { AgentPort } from '../../src/contracts/ports/runtime/agent/agentPort.ts';
import type { AgentResult } from '../../src/contracts/ports/runtime/agent/agentResult.ts';
import type { IntegrationRequest } from '../../src/contracts/ports/runtime/completionGate/integrationRequest.ts';
import { SubagentOrchestrator } from '../../src/kernel/subagent/subagentOrchestrator.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import { MockModel } from '../../src/index.ts';
import { metadata, policy } from '../fixtures/organizationPolicy.ts';
import { setup } from '../fixtures/verificationPlan.ts';

const review: IntegrationRequest['review'] = async ({ revision, coverageId, patchId }) => ({
  schemaVersion: 1, state: 'completed', coverage: 'complete', required: true, findings: 0, blocking: 0,
  reason: 'reviewed-patch', revision, coverageId, patchId,
});

const scenarios = ['pass', 'fail', 'move', 'drift', 'exhausted', 'disabled', 'save-race', 'save-failure', 'save-repair-failure', 'stale-review'] as const;

const prepare = async (scenario: typeof scenarios[number]) => {
  const writes: string[] = [];
  const switchPolicy = scenario === 'fail';
  const { kernel, root, dispatched, attempts } = await setup(
    scenario === 'exhausted' || scenario === 'disabled' ? scenario : 'normal',
    async path => {
      writes.push(path);
      if (scenario === 'move' && writes.length === 1) git('commit', '--allow-empty', '-m', 'moved');
      return 'allow';
    },
    switchPolicy ? parent => policy(parent, metadata('r2')) : undefined,
  );
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=test',
    '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=', ...args], { stdio: 'pipe', timeout: 15_000 });
  git('init', '--quiet');
  await writeFile(join(root, '.gitignore'), '.attestkern*/\n');
  await writeFile(join(root, 'right/verify.cjs'), "require('node:test').test('combined', () => require('node:assert/strict').ok(require('../left/index.cjs') + require('./index.cjs') < 86))");
  await writeFile(join(root, 'left/verify.cjs'), "require('node:test').test('left', () => require('node:assert/strict').ok(require('./index.cjs') >= 42))");
  git('add', '-A');
  git('commit', '-qm', 'baseline');
  await writeFile(join(root, 'local.txt'), 'keep');
  const children = new WeakMap<AttestRuntime, string>();
  const original = switchPolicy ? ConfigFactory.build({
    workspaceRoot: root, model: new MockModel(), storage: kernel.storage, auditRecords: true, maxSteps: 3,
    authZenPolicy: policy(join(root, '..'), metadata('r1')),
  }) : undefined;
  const ports: Partial<SubagentExecutionPorts> = {
    workspaceRoot: root, sandbox: kernel.runtime.sandbox, tools: kernel.runtime.tools, storage: kernel.storage,
    ...(original && { authZenPolicy: original.authZenEvaluator }),
    childRuntime: {
      build: child => {
        const runtime = {} as AttestRuntime;
        children.set(runtime, child.workspaceRoot);
        return runtime;
      },
      createAgent: runtime => ({
        runTask: async (task: string): Promise<AgentResult> => {
          const value = task === 'right' && scenario !== 'fail' ? '42 /* changed */' : '43';
          await writeFile(join(children.get(runtime)!, task, 'index.cjs'), 'module.exports = ' + value);
          if (scenario === 'pass' && task === 'left') {
            git('-C', children.get(runtime)!, 'commit', '-qam', 'child');
          }
          return { sessionId: task, finalText: 'done', persisted: true, steps: 1, events: [], usageTokens: task === 'left' ? 2 : 7 };
        },
      }) as AgentPort,
    },
  };
  const orchestrator = new SubagentOrchestrator(ports as SubagentExecutionPorts);
  const results = await orchestrator.runAll(['left', 'right'].map(task => ({ task, parentSessionId: 'p', depth: 0 })));
  assert.deepEqual(results.map(result => result.ok), [true, true]);
  assert.deepEqual(results.map(result => result.handoff?.budget.usageTokens), [2, 7]);
  for (const result of results) {
    const record = await kernel.verification.handoff('p', result.sessionId);
    assert.equal(record?.release, 'released');
    assert.equal(record?.changes.state, 'complete');
    assert.equal(record?.workspace.parentDirty, true);
    if (switchPolicy) assert.deepEqual(record?.policy, metadata('r1'));
    assert.ok(!JSON.stringify(record).includes(root));
    assert.equal(await kernel.verification.handoff('other', result.sessionId), undefined);
  }
  assert.equal(await readFile(join(root, 'left/index.cjs'), 'utf8'), 'module.exports = 42');
  const request: IntegrationRequest = {
    tasks: [{ taskId: 'left' }, { taskId: 'right', dependsOn: ['left'] }],
    ...(scenario === 'pass' && { environment: { required: true, currentId: () => 'e'.repeat(64) } }),
    review: async input => {
      if (scenario === 'drift') await writeFile(join(root, 'left/index.cjs'), 'external edit');
      if (scenario === 'stale-review') return { ...await review(input), patchId: '0'.repeat(64) };
      return review(input);
    },
  };
  return { kernel, root, request, writes, dispatched, attempts };
};

test.each(scenarios)(
  'R41 两份独立候选只在同版父计划和审查完成后交付 %s', async scenario => {
    const { kernel, root, request, writes, dispatched, attempts } = await prepare(scenario);
    let changedWhileSaving = false;
    if (scenario.startsWith('save-')) {
      const append = kernel.storage.append!.bind(kernel.storage);
      vi.spyOn(kernel.storage, 'append').mockImplementation(async (session, events, fromCount) => {
        const confirming = session === 'p' && (events.at(-1)?.payload as { state?: string })?.state === 'confirmed';
        if (session === 'p' && changedWhileSaving && scenario === 'save-repair-failure') throw new Error('offline');
        if (confirming && scenario === 'save-failure') throw new Error('unavailable');
        await append(session, events, fromCount);
        if (confirming) {
          await writeFile(join(root, 'left/index.cjs'), 'during-save');
          changedWhileSaving = true;
        }
      });
    }
    const integrate = () => kernel.verification.integrate('p', request);
    if (scenario === 'disabled') {
      await assert.rejects(integrate(), { code: 'NOT_CONFIGURED' });
      assert.equal(writes.length, 0);
    } else {
      const report = await integrate();
      assert.equal(report.deliverable, scenario === 'pass', JSON.stringify(report));
      assert.deepEqual(writes, ['left/index.cjs', 'right/index.cjs']);
      if (scenario === 'move' || scenario === 'exhausted') {
        assert.equal(report.applied, false);
        assert.equal(dispatched.length, 0);
      } else {
        assert.equal(report.applied, true);
        assert.equal(report.persisted, scenario !== 'save-repair-failure');
        assert.deepEqual(dispatched, ['left', 'right']);
        assert.equal(new Set(attempts).size, 2);
        assert.equal(report.verification?.state, scenario === 'fail' ? 'failed' : 'passed');
        assert.equal(report.state, scenario === 'pass' ? 'confirmed' : scenario === 'save-repair-failure' ? 'pending' : 'failed');
        if (scenario === 'fail') {
          const latest = (await kernel.storage.load('p')).at(-1)?.payload as { organization: object };
          assert.deepEqual(latest.organization, metadata('r2'));
          assert.deepEqual(report.paths, ['left/index.cjs', 'right/index.cjs']);
          assert.equal(report.recovery.length, 2);
        }
        if (scenario.startsWith('save-')) {
          assert.equal(report.recovery.length, 2);
          const latest = (await kernel.storage.load('p')).at(-1)?.payload as { state?: string; revision?: string; deliverable?: boolean };
          if (scenario === 'save-repair-failure') {
            assert.equal(changedWhileSaving, true);
            assert.equal(latest.revision, report.revision);
            assert.equal(report.reason, 'not-saved');
          } else assert.equal(latest.state, 'failed');
          assert.equal((await kernel.storage.load('p')).some(event =>
            (event.payload as { deliverable?: boolean })?.deliverable === true), false);
          assert.equal(latest.deliverable, false);
        }
        if (scenario === 'save-race' || scenario === 'save-repair-failure') assert.equal(await readFile(join(root, 'left/index.cjs'), 'utf8'), 'during-save');
        if (scenario === 'drift') assert.equal(await readFile(join(root, 'left/index.cjs'), 'utf8'), 'external edit');
        await assert.rejects(integrate(), { code: 'CONFLICT' });
        assert.equal(dispatched.length, 2);
      }
    }
    assert.equal(await readFile(join(root, 'local.txt'), 'utf8'), 'keep');
    if (scenario === 'move' || scenario === 'exhausted' || scenario === 'disabled') {
      assert.equal(await readFile(join(root, 'left/index.cjs'), 'utf8'), 'module.exports = 42');
    }
  }, 120_000,
);

test('R41 父审查被取消且无法保存失败状态，保留已应用和最后可查的待验证记录', async () => {
  const { kernel, request, dispatched } = await prepare('pass');
  const controller = new AbortController();
  const report = await kernel.verification.integrate('p', {
    ...request,
    review: async () => {
      vi.spyOn(kernel.storage, 'append').mockRejectedValue(new Error('offline'));
      controller.abort();
      return new Promise<never>(() => {});
    },
  }, controller.signal);
  assert.equal(report.applied, true);
  assert.equal(report.persisted, false);
  assert.equal(report.deliverable, false);
  assert.equal(report.state, 'pending');
  assert.equal(report.reason, 'not-saved');
  const latest = (await kernel.storage.load('p')).at(-1)?.payload as { reason: string };
  assert.equal(latest.reason, 'awaiting-verification');
  await assert.rejects(kernel.verification.integrate('p', request), { code: 'CONFLICT' });
  assert.deepEqual(dispatched, ['left', 'right']);
}, 120_000);

test('R41 依赖乱序、父文件被编辑或候选字节被替换均在授权前阻断', async () => {
  const { kernel, root, request, writes, dispatched } = await prepare('move');
  const integrate = (input = request) => kernel.verification.integrate('p', input);
  await assert.rejects(integrate({ ...request, tasks: [] }), { code: 'LIMIT_EXCEEDED' });
  await kernel.storage.save('waiting', [{
    type: 'turn_interrupted', sessionId: 'waiting', id: 'pending', timestamp: new Date().toISOString(), seq: 1,
    payload: { pendingRequests: [{ requestId: 'approval', resumeToken: 'token' }] },
  }]);
  await assert.rejects(kernel.verification.integrate('waiting', request), /无挂起请求/);
  const unstable = await integrate({ ...request, environment: { required: true, currentId: () => undefined } });
  assert.equal(unstable.applied, false);
  assert.equal(unstable.deliverable, false);
  await assert.rejects(integrate({ ...request, tasks: [...request.tasks].reverse() }), { code: 'CONFLICT' });
  const target = join(root, 'left/index.cjs');
  const original = await readFile(target);
  await writeFile(target, 'user edit');
  await assert.rejects(integrate(), { code: 'CONFLICT' });
  assert.equal(await readFile(target, 'utf8'), 'user edit');
  await writeFile(target, original);
  const artifact = join(root, '.attestkern/subagent-patches/left.patch');
  const bytes = await readFile(artifact);
  bytes[0] = 0;
  await writeFile(artifact, bytes);
  await assert.rejects(integrate(), /摘要不匹配/);
  assert.deepEqual(await readFile(target), original);
  assert.deepEqual(writes, []);
  assert.deepEqual(dispatched, []);
}, 120_000);
