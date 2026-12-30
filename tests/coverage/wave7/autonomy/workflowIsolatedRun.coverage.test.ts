/**
 * wave7 补测 · 工作流隔离外壳（`WorkflowIsolatedRun`）。
 *
 * 真实实现会创建 git worktree（本任务约束禁止起 git），故本文件把
 * `WorkflowIsolation` 与 `WorkflowRunner` 换成内存桩：只验证外壳对
 * 「隔离创建 → 运行体 → 提交前逐路径门禁 → 成功提交 / 失败丢弃 → finally 兜底丢弃」
 * 的编排，以及 sandbox 按隔离根重建的接线。
 *
 * 不落 git、不起子进程、不写真实文件。
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, vi } from 'vitest';

const isolationState = vi.hoisted(() => ({
  created: 0,
  committed: 0,
  discarded: 0,
  changed: ['a.txt'] as readonly string[],
  roots: [] as string[],
  runnerArgs: [] as unknown[][],
}));

vi.mock('../../../../src/kernel/autonomy/workflowIsolation/workflowIsolationCreator.ts', () => ({
  WorkflowIsolationCreator: class {
    public create(repoRoot: string): unknown {
      isolationState.created += 1;
      isolationState.roots.push(`${repoRoot}-iso`);
      return {
        root: `${repoRoot}-iso`,
        capture: async () => undefined,
        changedPaths: () => isolationState.changed,
        commit: () => {
          isolationState.committed += 1;
          return { ok: true, state: 'identical' };
        },
        discard: () => {
          isolationState.discarded += 1;
        },
      };
    }
  },
}));

vi.mock('../../../../src/kernel/autonomy/workflowRunner.ts', () => ({
  WorkflowRunner: class {
    public constructor(...args: unknown[]) {
      isolationState.runnerArgs.push(args);
    }

    public async run(): Promise<unknown> {
      return { ok: true, steps: [], blackboard: {}, runId: 'stub-run', resumed: [] };
    }
  },
}));

import { WorkflowIsolatedRun } from '../../../../src/kernel/autonomy/workflowIsolatedRun.ts';
import type { SubagentExecutionPorts } from '../../../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { WorkflowDef } from '../../../../src/contracts/ports/autonomy/workflowDef.ts';

/** 端口桩：只提供外壳与守卫用到的字段。 */
const portsOf = (workspaceRoot: string, rescope: boolean): SubagentExecutionPorts => {
  const sandbox = { check: async () => ({ allowed: true }) };
  return {
    workspaceRoot,
    sandbox: rescope ? { ...sandbox, rescope: () => sandbox } : sandbox,
    tools: { name: 'stub', list: () => [], execute: async () => ({ ok: true }) },
  } as unknown as SubagentExecutionPorts;
};

const def: WorkflowDef = { steps: [] };

test('WorkflowIsolatedRun.run：隔离成功时先过逐路径门禁再提交，finally 仍丢弃工作树', async () => {
  const beforeCommitted = isolationState.committed;
  const beforeDiscarded = isolationState.discarded;
  const guarded: string[][] = [];
  const seenRoots: string[] = [];
  const result = await WorkflowIsolatedRun.run(
    {
      isolate: true,
      repoRoot: '/repo',
      guard: async (paths) => {
        guarded.push([...paths]);
      },
    },
    async (root) => {
      seenRoots.push(root);
      return { ok: true };
    },
  );
  assert.deepEqual(seenRoots, ['/repo-iso']);
  assert.deepEqual(guarded, [['a.txt']]);
  assert.equal(isolationState.committed, beforeCommitted + 1);
  assert.equal(isolationState.discarded, beforeDiscarded + 1);
  assert.deepEqual(result, { ok: true, integration: { ok: true, state: 'identical' } });
});

test('WorkflowIsolatedRun.run：结果 not ok 时丢弃且不提交；无 guard 时不触发门禁', async () => {
  const beforeCommitted = isolationState.committed;
  const beforeDiscarded = isolationState.discarded;
  const result = await WorkflowIsolatedRun.run({ isolate: true, repoRoot: '/repo2' }, async () => ({
    ok: false,
  }));
  assert.deepEqual(result, { ok: false });
  assert.equal(isolationState.committed, beforeCommitted);
  assert.equal(isolationState.discarded, beforeDiscarded + 2, '失败路径显式丢弃 + finally 兜底各一次');
});

test('WorkflowIsolatedRun.run：非隔离路径不创建、不丢弃，根原样透传', async () => {
  const beforeCreated = isolationState.created;
  const beforeDiscarded = isolationState.discarded;
  const seenRoots: string[] = [];
  await WorkflowIsolatedRun.run({ isolate: false, repoRoot: '/shared' }, async (root) => {
    seenRoots.push(root);
    return { ok: true };
  });
  assert.deepEqual(seenRoots, ['/shared']);
  assert.equal(isolationState.created, beforeCreated);
  assert.equal(isolationState.discarded, beforeDiscarded);
});

test('WorkflowIsolatedRun.runWorkflow：persist 显式 fail-closed', async () => {
  await assert.rejects(
    () => WorkflowIsolatedRun.runWorkflow({ ...portsOf('/repo3', true), requireParentVerification: true }, {}, def),
    /需要父会话编号/u,
  );
  await assert.rejects(
    () => WorkflowIsolatedRun.runWorkflow(portsOf('/repo3', true), { persist: true }, def),
    /暂不支持 persist/u,
  );
});

test('WorkflowIsolatedRun.runWorkflow：隔离根重建 sandbox（rescope）并跑运行体', async () => {
  const checks: string[] = [];
  const sandbox = {
    check: async (request: { readonly target: string }) => {
      checks.push(request.target);
      return { allowed: true };
    },
    rescope: (root: string) => ({
      check: async (request: { readonly target: string }) => {
        checks.push(`${root}:${request.target}`);
        return { allowed: true };
      },
    }),
  };
  const ports = {
    workspaceRoot: '/repo4',
    sandbox,
    tools: { name: 'stub', list: () => [], execute: async () => ({ ok: true }) },
  } as unknown as SubagentExecutionPorts;
  let rescoped = 0;
  const originalRescope = sandbox.rescope;
  sandbox.rescope = (root: string) => {
    rescoped += 1;
    return originalRescope(root);
  };
  const result = await WorkflowIsolatedRun.runWorkflow(ports, {}, def);
  assert.equal((result as { readonly ok: boolean }).ok, true);
  assert.equal(checks.length, 1, '提交前必须逐路径过门禁');
  assert.equal(checks[0], join('/repo4', 'a.txt'));
  assert.equal(rescoped, 1, '隔离根必须经 rescope 重建沙箱');
  assert.match(String(isolationState.roots.at(-1) ?? ''), /^\/repo4-iso$/u);
});

test('WorkflowIsolatedRun.runWorkflow：sandbox 不支持 rescope 时按原端口降级', async () => {
  const checks: string[] = [];
  const ports = {
    workspaceRoot: '/repo5',
    sandbox: {
      check: async (request: { readonly target: string }) => {
        checks.push(request.target);
        return { allowed: true };
      },
    },
    tools: { name: 'stub', list: () => [], execute: async () => ({ ok: true }) },
  } as unknown as SubagentExecutionPorts;
  await WorkflowIsolatedRun.runWorkflow(ports, {}, def);
  assert.equal(checks.length, 1);
});

test('CR2 M8：零改动成功不得因空写集被判失败', async () => {
  const previous = isolationState.changed;
  isolationState.changed = [];
  try {
    const result = await WorkflowIsolatedRun.runWorkflow(portsOf('/repo6', false), {}, def);
    assert.equal((result as { readonly ok: boolean }).ok, true, '空写集应直接放行（没有副作用可审）');
  } finally {
    isolationState.changed = previous;
  }
});
