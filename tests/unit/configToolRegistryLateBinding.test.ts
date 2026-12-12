/**
 * 装配层晚绑定（2026-12-12 CR R4/p09-1）：`configToolRegistry` 交给 shell 的是
 * 「按 ctx 根解析 wrapper 的函数」而不是装配期绑定实例。判据：
 *  - 父会话（ctx 根 == 装配根）直接用装配期沙箱；
 *  - 子会话（ctx 根 == 隔离树）先 `rescope(隔离树)` 再包装命令，输出来自子根沙箱。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ConfigToolRegistry } from '../../src/kernel/config/configToolRegistry.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { AutoEscalation } from '../../src/kernel/adapters/escalation/autoEscalation.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MemoryPlan } from '../../src/kernel/adapters/plan/memoryPlan.ts';
import { MemorySpill } from '../../src/kernel/adapters/spill/memorySpill.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { MemoryTodo } from '../../src/kernel/adapters/todo/memoryTodo.ts';
import { DefaultUserResponder } from '../../src/kernel/adapters/user/defaultUserResponder.ts';
import { FileScratchpad } from '../../src/kernel/adapters/memory/fileScratchpad.ts';
import { Bm25MemoryIndex } from '../../src/kernel/adapters/retrieval/bm25MemoryIndex.ts';
import { ToolDiscovery } from '../../src/kernel/search/toolDiscovery.ts';
import type { SubagentPortSeed } from '../../src/contracts/ports/config/subagentPortSeed.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';

test('子会话 shell 的 wrapper 按隔离树重建（不是装配期父根实例）', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-late-binding-'));
  const childRoot = join(workspace, '.attestkern-worktrees', 'wt-1');
  mkdirSync(childRoot, { recursive: true });
  try {
    const rescopedRoots: string[] = [];
    const scoped: SandboxPort = {
      name: 'scoped',
      check: async () => ({ allowed: true }),
      wrapCommand: () => 'echo scoped-from-child',
    };
    const sandbox: SandboxPort = {
      name: 'parent',
      check: async () => ({ allowed: true }),
      wrapCommand: (command) => command,
      rescope: (workspaceRoot: string): SandboxPort => {
        rescopedRoots.push(workspaceRoot);
        return scoped;
      },
    };
    const seed = {
      workspaceRoot: workspace,
      maxSteps: 4,
      goalMaxIterations: 1,
      model: { name: 'm', generate: async () => ({ text: '' }) },
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      sandbox,
      approvals: new AutoApproval(),
      escalation: new AutoEscalation(),
      elevatedSandbox: sandbox,
      spill: new MemorySpill(),
      spiller: { apply: async (_tool: string, result: unknown) => result },
      longTermMemory: undefined,
      subagent: {},
    } as unknown as SubagentPortSeed;
    const tools = ConfigToolRegistry.defaultTools(
      seed,
      undefined,
      undefined,
      {
        todo: new MemoryTodo(),
        plan: new MemoryPlan(),
        userResponder: new DefaultUserResponder(),
        planMode: false,
        scratchpad: new FileScratchpad(() => workspace),
      },
      new ToolDiscovery(),
      new Bm25MemoryIndex(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
    const call = {
      id: 'call-shell',
      name: TOOL_NAMES.shell,
      arguments: { command: 'echo parent' },
    };
    const parent = await tools.port.execute(call, { sessionId: 'root', workspaceRoot: workspace });
    assert.equal(parent.ok, true);
    assert.match(String(parent.output), /parent/u);
    assert.deepEqual(rescopedRoots, [], '父会话根 == 装配根时不得重建');

    const child = await tools.port.execute(call, { sessionId: 'child', workspaceRoot: childRoot });
    assert.equal(child.ok, true);
    assert.match(String(child.output), /scoped-from-child/u, '子会话命令必须经按隔离树重建的 wrapper');
    assert.deepEqual(rescopedRoots, [childRoot], 'rescope 必须收到 ctx 根（子工作树）');
  } finally {
    rmSync(workspace, { recursive: true, force: true, maxRetries: 3 });
  }
});
