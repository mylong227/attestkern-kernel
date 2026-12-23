/**
 * `SubagentOrchestrator` 失败归并与沙箱 rescope（2026-12-12 CR R4/p09-6 / R4/p09-1）。
 *
 * `WorktreeOps` / `SubagentRunner` 换成内存桩：只验证编排层自身（不建 git、不起子进程）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  createError: undefined as Error | undefined,
  worktreePath: '',
  runnerSandbox: undefined as unknown,
  runnerWorkspaceRoot: '',
  runnerResult: undefined as unknown,
  runnerCalls: 0,
  runnerFailAt: undefined as number | undefined,
}));

vi.mock('../../src/kernel/subagent/worktreeOps.ts', () => ({
  worktreeOps: {
    createWorktree: async (): Promise<unknown> => {
      if (state.createError !== undefined) throw state.createError;
      return { path: state.worktreePath, isolated: 'git', cleanup: async () => undefined };
    },
    collectChanges: async (): Promise<unknown> => ({ files: [], truncated: false }),
    persistChanges: async (): Promise<unknown> => ({ relativePath: 'p.patch', bytes: 0 }),
  },
}));

vi.mock('../../src/kernel/subagent/subagentRunner.ts', () => ({
  SubagentRunner: class {
    public constructor(private readonly ports: unknown, _maxSteps: number) {}

    public async run(): Promise<unknown> {
      const ports = this.ports as { sandbox: unknown; workspaceRoot: string };
      state.runnerSandbox = ports.sandbox;
      state.runnerWorkspaceRoot = ports.workspaceRoot;
      state.runnerCalls += 1;
      if (state.runnerFailAt === state.runnerCalls) {
        throw new Error('runner exploded');
      }
      return state.runnerResult;
    }
  },
}));

import { SubagentOrchestrator } from '../../src/kernel/subagent/subagentOrchestrator.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { AutoEscalation } from '../../src/kernel/adapters/escalation/autoEscalation.ts';
import { CancelledError } from '../../src/kernel/core/loop/cancelledError.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { MemorySpill } from '../../src/kernel/adapters/spill/memorySpill.ts';
import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { SubagentRequest } from '../../src/kernel/subagent/subagentTypes.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';

const roots: string[] = [];

const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-subagent-orch-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** 记录 rescope 根的沙箱桩。 */
const sandboxOf = (rescopes: string[]): SandboxPort => ({
  name: 'stub',
  check: async () => ({ allowed: true }),
  rescope: (workspaceRoot: string): SandboxPort => {
    rescopes.push(workspaceRoot);
    return sandboxOf(rescopes);
  },
});

const portsOf = (workspaceRoot: string, sandbox: SandboxPort): SubagentExecutionPorts =>
  ({
    workspaceRoot,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    tools: { name: 'stub', list: () => [], execute: async () => ({ ok: true }) },
    sandbox,
    approvals: new AutoApproval(),
    escalation: new AutoEscalation(),
    elevatedSandbox: { check: async () => ({ allowed: true }) },
    spill: new MemorySpill(),
    spiller: { apply: async (_tool: string, result: unknown) => result },
    longTermMemory: undefined,
    model: { name: 'm', generate: async () => ({ text: '' }) },
  }) as unknown as SubagentExecutionPorts;

const requestOf = (): SubagentRequest => ({ task: 'do', parentSessionId: 'p', depth: 0 });

const resultOf = (): unknown => ({
  ok: true,
  sessionId: 'child',
  output: 'done',
  steps: 1,
  durationMs: 1,
  depth: 1,
  events: [],
});

test('worktree 创建失败 ⇒ 失败结果（不向调用方抛）', async () => {
  state.createError = new Error('cpSync EACCES');
  state.worktreePath = join(rootOf(), 'wt');
  const orchestrator = new SubagentOrchestrator(portsOf(rootOf(), sandboxOf([])), {});
  const result = await orchestrator.run(requestOf());
  assert.equal(result.ok, false);
  assert.match(String(result.error), /cpSync EACCES/u);
  state.createError = undefined;
});

test('创建期取消 ⇒ CANCELLED_BY_PARENT 失败结果（保留可渲染文案）', async () => {
  state.createError = new CancelledError('parent');
  const orchestrator = new SubagentOrchestrator(portsOf(rootOf(), sandboxOf([])), {});
  const result = await orchestrator.run(requestOf());
  assert.equal(result.ok, false);
  assert.match(String(result.error), /取消/u);
  state.createError = undefined;
});

test('runAll：单个子任务失败不丢兄弟结果（allSettled 归并）', async () => {
  state.worktreePath = join(rootOf(), 'wt');
  state.runnerResult = resultOf();
  state.runnerCalls = 0;
  state.runnerFailAt = 2;
  const orchestrator = new SubagentOrchestrator(portsOf(rootOf(), sandboxOf([])), {});
  const [first, second] = await orchestrator.runAll([requestOf(), requestOf()]);
  assert.equal(first?.ok, true, '兄弟结果不得因另一个失败而整体丢弃');
  assert.equal(second?.ok, false);
  assert.match(String(second?.error), /runner exploded/u);
  state.runnerFailAt = undefined;
});

test('rescope：子代 sandbox 按 worktree 根重建并随 ports 下传', async () => {
  const root = rootOf();
  state.worktreePath = join(root, 'wt');
  state.runnerResult = resultOf();
  const rescopes: string[] = [];
  const orchestrator = new SubagentOrchestrator(portsOf(root, sandboxOf(rescopes)), {});
  const result = await orchestrator.run(requestOf());
  assert.equal(result.ok, true);
  assert.equal(state.runnerWorkspaceRoot, state.worktreePath);
  assert.deepEqual(rescopes, [state.worktreePath]);
  assert.equal((state.runnerSandbox as SandboxPort).name, 'stub');
  assert.notEqual(state.runnerSandbox, undefined);
});
