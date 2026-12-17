/**
 * 子代理隔离面（2026-12-12 CR）：
 *  - R4/p09-1：按子根 rescope 的沙箱必须是 runtime/gate/container 的**同一实例**；
 *  - R4/p09-3：`verificationState:'failed'` 与 `unverified` 同等标注；
 *  - R3-U6：子代工具视图是**装饰后**端口，`lastFailure` 透明转发。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { SubagentRuntimeFactory } from '../../src/kernel/subagent/subagentRuntimeFactory.ts';
import { SubagentTool } from '../../src/kernel/adapters/tool/workflow/subagentTool.ts';
import { ToolSubset } from '../../src/kernel/subagent/toolSubset.ts';
import { ServiceKeys } from '../../src/kernel/composition/serviceKeys.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { MemorySpill } from '../../src/kernel/adapters/spill/memorySpill.ts';
import type { SubagentPortsShape } from '../../src/contracts/ports/subagent/subagentPortsShape.ts';
import type { SubagentOrchestrator } from '../../src/kernel/subagent/subagentOrchestrator.ts';
import type { SubagentResult } from '../../src/kernel/subagent/subagentTypes.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';

/** 子代工厂端口桩（只填工厂实际读取的字段）。 */
const factoryPortsOf = (workspaceRoot: string, sandbox: unknown): SubagentPortsShape =>
  ({
    workspaceRoot,
    storage: new MemoryStorage(),
    model: { name: 'm', generate: async () => ({ text: '' }) },
    approvals: { name: 'allow', decide: async () => 'allow' },
    sandbox,
    escalation: { name: 'auto', escalate: async () => ({ allowed: true }) },
    elevatedSandbox: { check: async () => ({ allowed: true }) },
    events: new SilentEventPort(),
    tools: { name: 't', list: () => [], execute: async () => ({ ok: true }) } as unknown as ToolPort,
    spill: new MemorySpill(),
    spiller: { apply: async (_tool: string, result: unknown) => result },
    longTermMemory: undefined,
  }) as unknown as SubagentPortsShape;

test('R4/p09-1：rescope 后的沙箱是 runtime/gate/container 的同一实例', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-subagent-sandbox-'));
  try {
    const rescoped = {
      name: 'rescoped',
      check: async () => ({ allowed: true }),
    };
    const parent = {
      name: 'parent',
      check: async () => ({ allowed: false }),
      rescope: (newRoot: string): unknown => {
        assert.equal(newRoot, root);
        return rescoped;
      },
    };
    const ports = factoryPortsOf(root, parent);
    const extra = {
      longTermMemoryScope: 'local',
      ctaStepUp: { authorize: async () => undefined },
      authZenPolicy: { decide: async () => { throw new Error('policy unavailable'); } },
    };
    const runtime = new SubagentRuntimeFactory().build(
      { ...ports, ...extra },
      { name: 't', list: () => [], execute: async () => ({ ok: true }) } as unknown as ToolPort,
      new SilentEventPort(),
      2,
    );
    assert.equal(runtime.config.longTermMemoryScope, extra.longTermMemoryScope);
    assert.equal(runtime.config.ctaStepUp, extra.ctaStepUp);
    assert.equal(runtime.config.authZenEvaluator, extra.authZenPolicy);
    assert.equal(runtime.config.sandbox, rescoped, 'config.sandbox 必须是重建实例');
    assert.equal(runtime.sandbox, rescoped, '执行面（runtime.sandbox）必须用同一实例');
    assert.equal(runtime.container.get(ServiceKeys.sandbox), rescoped, '容器注册必须用同一实例');
    // 门禁的沙箱也必须是重建实例：文件写裁决走 runtime.sandbox 的 check。
    let gateChecks = 0;
    const gated = {
      name: 'rescoped-gated',
      check: async () => {
        gateChecks += 1;
        return { allowed: true };
      },
    };
    const parent2 = {
      name: 'parent',
      check: async () => ({ allowed: false }),
      rescope: (): unknown => gated,
    };
    const runtime2 = new SubagentRuntimeFactory().build(
      factoryPortsOf(root, parent2),
      { name: 't', list: () => [], execute: async () => ({ ok: true }) } as unknown as ToolPort,
      new SilentEventPort(),
      2,
    );
    assert.equal(await runtime2.gate.gate({ id: 'c1', name: 'read_file', arguments: { path: 'a.ts' } }, 's1'), undefined);
    assert.ok(gateChecks > 0, 'ToolGate 必须用重建实例做裁决（否则父根规则仍在生效）');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const resultOf = (verificationState: 'failed' | 'unverified' | undefined): SubagentResult => ({
  ok: true,
  sessionId: 'sess-child',
  output: '已完成',
  steps: 1,
  durationMs: 1,
  depth: 1,
  events: [],
  ...(verificationState !== undefined ? { verificationState } : {}),
});

/** 固定返回某个结果的编排器桩。 */
const orchestratorOf = (result: SubagentResult): SubagentOrchestrator =>
  ({ run: async () => result }) as unknown as SubagentOrchestrator;

const callOf = (): { id: string; name: string; arguments: Record<string, unknown> } => ({
  id: 'call-1',
  name: 'subagent',
  arguments: { task: 'do it' },
});

test('R4/p09-3：failed 与 unverified 同等标注，不得读成已验证', async () => {
  const failed = await new SubagentTool(orchestratorOf(resultOf('failed'))).handle(callOf(), {
    sessionId: 'p',
    workspaceRoot: process.cwd(),
  });
  assert.match(String(failed.output), /验证失败/u);
  assert.match(String(failed.output), /不要把它的"已完成"当作已验证事实/u);

  const unverified = await new SubagentTool(orchestratorOf(resultOf('unverified'))).handle(callOf(), {
    sessionId: 'p',
    workspaceRoot: process.cwd(),
  });
  assert.match(String(unverified.output), /未验证/u);

  const clean = await new SubagentTool(orchestratorOf(resultOf(undefined))).handle(callOf(), {
    sessionId: 'p',
    workspaceRoot: process.cwd(),
  });
  assert.doesNotMatch(String(clean.output), /验证失败|未验证/u);
});

test('R3-U6：ToolSubset 转发装饰端口的 lastFailure', () => {
  const inner = {
    name: 'decorated',
    list: () => [{ name: 'write_file', description: 'w', parameters: { type: 'object', properties: {} } }],
    execute: async () => ({ callId: 'c1', ok: true }),
    lastFailure: (sessionId: string): string | undefined => `failed:${sessionId}`,
  } as ToolPort;
  const subset = new ToolSubset(inner, new Set(['write_file']));
  assert.equal(subset.lastFailure('s-child'), 'failed:s-child');
  const bare: ToolPort = {
    name: 'bare',
    list: () => [],
    execute: async () => ({ callId: 'c1', ok: true }),
  };
  assert.equal(new ToolSubset(bare, new Set(['write_file'])).lastFailure('s'), undefined);
});
