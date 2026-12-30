/**
 * wave7 补测 · 子智能体域。
 *
 * - `SubagentOrchestrator`：本文件把 `WorktreeOps` 与 `SubagentRunner` 换成内存桩，
 *   只验证编排层自身：运行体抛错 → 失败结果、清理抛错 → 仅告警、无事件不持久化、
 *   无改动不采集、改动被截断的显式标记、copy 模式禁写。**不建 git / 不起子进程**。
 * - `SubagentRuntimeFactory`：JSONL / SQLite 存储重定位、附件外置器、无 location 的
 *   存储降级、scratchpad 根绑定与容器键注册。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  runnerResult: undefined as unknown,
  runnerError: undefined as Error | undefined,
  worktree: undefined as unknown,
  changes: { files: [] as readonly string[], truncated: false },
  cleanupError: undefined as Error | undefined,
  collectError: undefined as Error | undefined,
  persisted: [] as string[],
}));

vi.mock('../../../../src/kernel/subagent/subagentRunner.ts', () => ({
  SubagentRunner: class {
    public constructor(..._args: readonly unknown[]) {}

    public async run(): Promise<unknown> {
      if (state.runnerError !== undefined) throw state.runnerError;
      return state.runnerResult;
    }
  },
}));

vi.mock('../../../../src/kernel/subagent/worktreeOps.ts', () => ({
  worktreeOps: {
    createWorktree: async (): Promise<unknown> => state.worktree,
    collectChanges: async (): Promise<unknown> => {
      if (state.collectError !== undefined) throw state.collectError;
      return state.changes;
    },
    persistChanges: async (_root: string, sessionId: string): Promise<unknown> => {
      state.persisted.push(sessionId);
      return { relativePath: `.attestkern/subagent-patches/${sessionId}.patch`, bytes: 12 };
    },
  },
}));

import { SubagentOrchestrator } from '../../../../src/kernel/subagent/subagentOrchestrator.ts';
import { SubagentRuntimeFactory } from '../../../../src/kernel/composition/subagentRuntimeFactory.ts';
import { FileScratchpad } from '../../../../src/kernel/adapters/memory/fileScratchpad.ts';
import { JsonlStorage } from '../../../../src/kernel/adapters/storage/jsonlStorage.ts';
import { SqliteStorage } from '../../../../src/kernel/adapters/storage/sqliteStorage.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { AutoEscalation } from '../../../../src/kernel/adapters/escalation/autoEscalation.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemorySpill } from '../../../../src/kernel/adapters/spill/memorySpill.ts';
import type { SubagentExecutionPorts } from '../../../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { SubagentRequest, SubagentResult } from '../../../../src/kernel/subagent/subagentTypes.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';

const roots: string[] = [];

/** 独立临时根（`attestkern-cov-y-` 前缀）。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-y-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const requestOf = (): SubagentRequest => ({ task: 'do', parentSessionId: 'p', depth: 0 });

const resultOf = (extra: Partial<SubagentResult> = {}): SubagentResult => ({
  ok: true,
  sessionId: 'sess-child',
  output: 'done',
  steps: 1,
  durationMs: 1,
  depth: 0,
  events: [],
  ...extra,
});

/** 编排端口桩。 */
const portsOf = (workspaceRoot: string): SubagentExecutionPorts =>
  ({
    workspaceRoot,
    storage: { name: 'stub', save: async () => undefined, load: async () => [] },
    events: new SilentEventPort(),
    tools: {
      name: 'stub',
      list: () => [{ name: 'read_file' }],
      execute: async () => ({ ok: true }),
    },
    sandbox: new PassthroughSandbox(),
    approvals: new AutoApproval(),
    escalation: new AutoEscalation(),
  }) as unknown as SubagentExecutionPorts;

/** 工作树桩（isolated 档可切）。 */
const worktreeOf = (isolated: 'git' | 'copy'): unknown => ({
  path: join(rootOf(), 'wt'),
  isolated,
  cleanup: async (): Promise<void> => {
    if (state.cleanupError !== undefined) throw state.cleanupError;
  },
});

test('SubagentOrchestrator：运行体抛错 → 失败结果（不向调用方抛）', async () => {
  state.worktree = worktreeOf('copy');
  state.runnerError = new Error('runner exploded');
  state.runnerResult = undefined;
  const orchestrator = new SubagentOrchestrator(portsOf(rootOf()), {});
  const result = await orchestrator.run(requestOf());
  assert.equal(result.ok, false);
  assert.match(String(result.error), /runner exploded/u);
});

test('SubagentOrchestrator：cleanup 抛错只告警，结果照常返回；无事件不落父存储', async () => {
  state.runnerError = undefined;
  state.runnerResult = resultOf({ events: undefined } as unknown as Partial<SubagentResult>);
  state.worktree = worktreeOf('copy');
  state.cleanupError = new Error('EPERM: 文件被占用');
  const saves: string[] = [];
  const ports = portsOf(rootOf());
  vi.spyOn(ports.storage, 'save').mockImplementation(async (id) => { saves.push(id); });
  try {
    const orchestrator = new SubagentOrchestrator(ports, {});
    const result = await orchestrator.run(requestOf());
    assert.equal(result.ok, true);
    assert.deepEqual(saves, []);
    assert.equal(result.handoff?.release, 'failed');
    assert.equal(result.handoff?.persisted, false);
  } finally {
    state.cleanupError = undefined;
  }
});

test('SubagentOrchestrator：无改动不保存补丁，父存储保留原事件再追加释放状态', async () => {
  state.runnerResult = resultOf({ events: [{
    type: 'system', sessionId: 'sess-child', id: 'child-start', timestamp: new Date().toISOString(), payload: {},
  }] });
  state.worktree = worktreeOf('git');
  state.changes = { files: [], truncated: false };
  state.persisted = [];
  const storage = new MemoryStorage();
  const append = vi.spyOn(storage, 'append');
  const orchestrator = new SubagentOrchestrator({ ...portsOf(rootOf()), storage }, {});
  const result = await orchestrator.run(requestOf());
  assert.equal(result.changedFiles, undefined);
  assert.deepEqual(state.persisted, []);
  assert.deepEqual(append.mock.calls.map(([id, , count]) => [id, count]), [['sess-child', 0], ['sess-child', 2]]);
  const stored = await storage.load('sess-child');
  assert.deepEqual(stored.map(item => item.type), ['system', 'effect', 'effect']);
  assert.equal(result.handoff?.release, 'released');
  assert.equal(result.handoff?.persisted, true);
});

test('SubagentOrchestrator：改动被截断 ⇒ patchTruncated 与文件清单回传', async () => {
  state.runnerResult = resultOf();
  state.worktree = worktreeOf('git');
  state.changes = { files: ['a.txt'], truncated: true };
  state.persisted = [];
  const orchestrator = new SubagentOrchestrator(portsOf(rootOf()), {});
  const result = await orchestrator.run(requestOf());
  assert.deepEqual(result.changedFiles, ['a.txt']);
  assert.equal(result.patchTruncated, true);
  assert.match(String(result.patchPath), /subagent-patches/u);
  assert.deepEqual(state.persisted, ['sess-child']);
});

test('SubagentOrchestrator：采集失败 ⇒ writesUnrecoverable（不静默）', async () => {
  state.runnerResult = resultOf();
  state.worktree = worktreeOf('git');
  state.changes = { files: ['a.txt'], truncated: false };
  state.collectError = new Error('git 不可用');
  try {
    const orchestrator = new SubagentOrchestrator(portsOf(rootOf()), {});
    const result = await orchestrator.run(requestOf());
    assert.equal(result.writesUnrecoverable, true);
  } finally {
    state.collectError = undefined;
  }
});

test('SubagentOrchestrator：copy 模式禁止写类工具并标记 writesForbidden', async () => {
  state.runnerResult = resultOf();
  state.worktree = worktreeOf('copy');
  const orchestrator = new SubagentOrchestrator(portsOf(rootOf()), {});
  const result = await orchestrator.run(requestOf());
  assert.equal(result.writesForbidden, true);
});

const factoryTools: ToolPort = {
  name: 't',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true }),
};

/** 工厂端口桩。 */
const factoryPortsOf = (workspaceRoot: string, storage: unknown): SubagentExecutionPorts =>
  ({
    workspaceRoot,
    storage,
    model: { name: 'm', generate: async () => ({ text: '' }) },
    approvals: { name: 'allow', decide: async () => 'allow' },
    sandbox: { check: async () => ({ allowed: true }) },
    escalation: { name: 'auto', escalate: async () => ({ allowed: true }) },
    elevatedSandbox: { check: async () => ({ allowed: true }) },
    events: new SilentEventPort(),
    tools: factoryTools,
    spill: new MemorySpill(),
    spiller: { apply: async (_tool: string, result: unknown) => result },
    longTermMemory: undefined,
    fragments: 'frag',
  }) as unknown as SubagentExecutionPorts;

test('SubagentRuntimeFactory：JSONL 存储重定位到子根 .attestkern-storage 并挂附件外置器', () => {
  const root = rootOf();
  mkdirSync(root, { recursive: true });
  const factory = new SubagentRuntimeFactory();
  const runtime = factory.build(
    factoryPortsOf(root, new JsonlStorage(join(root, 'parent-store'))), factoryTools, new SilentEventPort(), 4,
  );
  assert.equal(runtime.config.storage.location, join(root, '.attestkern-storage'));
  assert.notEqual(runtime.config.attachmentSpiller, undefined);
  assert.notEqual(runtime.attachmentSpiller, undefined);
  const scratchpad = runtime.config.scratchpad;
  assert.ok(scratchpad instanceof FileScratchpad);
  assert.ok(scratchpad.filePath().startsWith(root), 'scratchpad 根必须绑定子工作区');
  assert.equal(runtime.config.workspaceRoot, root);
});

test('SubagentRuntimeFactory：SQLite 存储重定位到子根 events.db，句柄随 dispose 释放（幂等）', async () => {
  const root = rootOf();
  const factory = new SubagentRuntimeFactory();
  const parent = new SqliteStorage(join(root, 'parent.db'));
  const runtime = factory.build(
    factoryPortsOf(root, parent),
    factoryTools,
    new SilentEventPort(),
    2,
  );
  try {
    assert.match(String(runtime.config.storage.location), /\.attestkern-storage[/\\]events\.db$/u);
    // 2026-12-12 CR P1-5：自建 SQLite 的句柄由运行时 dispose 关闭（此前无人关，长驻服务漏连接）。
    await runtime.dispose?.();
    await runtime.dispose?.();
    await assert.rejects(
      runtime.config.storage.listSessions?.() ?? Promise.resolve(),
      /not open|closed|database/iu,
      'dispose 之后连接必须已关闭',
    );
  } finally {
    parent.close();
  }
});

test('SubagentRuntimeFactory：sandbox 支持 rescope 时按子根重建', () => {
  const root = rootOf();
  const rescoped = { name: 'child', check: async () => ({ allowed: true } as const) };
  const ports = {
    ...factoryPortsOf(root, new MemoryStorage()),
    sandbox: {
      name: 'parent',
      check: async () => ({ allowed: false, reason: 'parent', category: 'path' } as const),
      rescope: () => rescoped,
    },
  };
  const runtime = new SubagentRuntimeFactory().build(
    ports,
    factoryTools,
    new SilentEventPort(),
    2,
  );
  assert.equal(runtime.config.sandbox, rescoped);
});

test('SubagentRuntimeFactory：内存存储无 location ⇒ 原样复用且不挂附件外置器', () => {
  const root = rootOf();
  const memory = new MemoryStorage();
  const factory = new SubagentRuntimeFactory();
  const runtime = factory.build(
    factoryPortsOf(root, memory),
    factoryTools,
    new SilentEventPort(),
    2,
  );
  assert.equal(runtime.config.storage, memory);
  assert.equal(runtime.config.attachmentSpiller, undefined);
  assert.equal(runtime.dispose, undefined, '宿主注入的存储不代关 ⇒ 无 dispose 钩子');
});

test('SubagentRuntimeFactory：审计 / CTA / 效果日志 / 回合预算随父级透传（委派不得降档）', () => {
  const root = rootOf();
  const factory = new SubagentRuntimeFactory();
  const ports = {
    ...factoryPortsOf(root, new MemoryStorage()),
    auditRecords: true,
    auditPrincipal: 'user:alice',
    ctaMode: 'enforce' as const,
    effectJournal: true,
    turnTokenBudget: 12_345,
  };
  const runtime = factory.build(
    ports,
    factoryTools,
    new SilentEventPort(),
    2,
  );
  assert.equal(runtime.config.auditRecords, true);
  assert.equal(runtime.config.auditPrincipal, 'user:alice');
  assert.equal(runtime.config.ctaMode, 'enforce');
  assert.equal(runtime.config.effectJournal, true);
  assert.equal(runtime.config.turnTokenBudget, 12_345);
});
