/**
 * 子代理失败也必须留下轨迹（2026-11-11 审计 P2 闭环）。
 *
 * 缺陷形态：`SubagentRunner.run` 没有 catch，模型/工具链异常一路冒泡到编排器；编排器的
 * `failure()` 用 `Id.id('sess')` 造一个**从未存在**的 sessionId + 空 events ⇒
 * `persistTrace` 直接短路（events 为空），子代整条轨迹随隔离工作树一起删除，
 * `trace read --session <child>` 永远查不到；`link()` 也被跳过，父会话看不到失败子代。
 *
 * 判据：模型抛错时，结果仍带**真实** sessionId 与已收集事件，编排器照常落盘并建父子关系。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { Agent } from '../../src/kernel/composition/agent.ts';

import { SubagentOrchestrator } from '../../src/kernel/subagent/subagentOrchestrator.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { AutoEscalation } from '../../src/kernel/adapters/escalation/autoEscalation.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { MemorySpill } from '../../src/kernel/adapters/spill/memorySpill.ts';
import type { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import type { ModelOutput, ModelPort } from '../../src/contracts/ports/model/model.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { subagentRuntimeFactory } from '../../src/kernel/composition/subagentRuntimeFactory.ts';
import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';

/** 恒抛错的模型（模拟上游 500 / 适配器崩溃）。 */
class FailingModel implements ModelPort {
  public readonly name = 'failing';

  /** @returns 永不返回（直接抛错）。 */
  public async generate(): Promise<ModelOutput> {
    throw new Error('上游模型 500');
  }
}

/** 记账存储：记录每次 save 的 sessionId 与事件数。 */
class RecordingStorage {
  public readonly saves: { readonly sessionId: string; readonly count: number }[] = [];

  /**
   * @param sessionId 会话 id。
   * @param events 事件数组。
   * @returns 完成。
   */
  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    this.saves.push({ sessionId, count: events.length });
  }

  /** @returns 空历史。 */
  public async load(): Promise<readonly SessionEvent[]> {
    return [];
  }
}

/** 空工具端口。 */
const emptyTools: ToolPort = {
  name: 'empty',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

const portsOf = (workspace: string, storage: RecordingStorage): SubagentExecutionPorts => ({
    childRuntime: subagentRuntimeFactory,
  model: new FailingModel(),
  tools: emptyTools,
  storage: storage as unknown as MemoryStorage,
  events: new SilentEventPort(),
  sandbox: new PassthroughSandbox(),
  approvals: new AutoApproval(),
  escalation: new AutoEscalation(),
  elevatedSandbox: new PassthroughSandbox(),
  spill: new MemorySpill(),
  spiller: { apply: async (_tool: string, result: unknown) => result },
  workspaceRoot: workspace,
  maxSteps: 2,
  longTermMemory: {},
  goalMaxIterations: 1,
} as unknown as SubagentExecutionPorts);

test.each([{ aborted: true }, { truncated: true }, { verificationState: 'failed' as const },
  { verificationState: 'unverified' as const }, { interrupted: true }, { persisted: false }])(
  '未完成的子回合不得作为成功结果交付 %o', async (state) => {
    const workspace = mkdtempSync(join(tmpdir(), 'attestkern-child-state-'));
    const run = vi.spyOn(Agent.prototype, 'runTask').mockResolvedValue({ sessionId: 'child', steps: 1, events: [], ...state });
    try {
      const runner = new SubagentOrchestrator(portsOf(workspace, new RecordingStorage()), { maxSteps: 2, maxDepth: 2 });
      const result = await runner.run({ task: '状态检查', parentSessionId: 'parent', depth: 1 });
      assert.equal(result.ok, false);
      assert.equal(result.sessionId, 'child');
      assert.ok(result.error);
    } finally {
      run.mockRestore();
      rmSync(workspace, { recursive: true, force: true });
    }
  });

test('子代理失败仍保留轨迹与真实 sessionId，并进父子树', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'attestkern-subagent-fail-'));
  try {
    const storage = new RecordingStorage();
    const ports = portsOf(workspace, storage);
    const orchestrator = new SubagentOrchestrator(ports, { maxSteps: 2, maxDepth: 2 });

    const result = await orchestrator.run({
      task: '会失败的子任务',
      parentSessionId: 'parent-1',
      depth: 1,
    });

    assert.equal(result.ok, false, '模型抛错必须如实转成失败结果');
    assert.match(String(result.error), /上游模型 500/u);
    assert.ok(result.events.length > 0, '子代已产生的事件不得被丢弃（否则审计链在子代理处断开）');
    const childSessionId = result.events[0]?.sessionId;
    assert.ok(childSessionId !== undefined && childSessionId !== '', '事件里必须带真实 sessionId');
    assert.equal(result.sessionId, childSessionId, '结果的 sessionId 必须取自真实事件（不是伪造 id）');
    assert.ok(
      storage.saves.some((save) => save.sessionId === result.sessionId && save.count > 0),
      '失败子代的轨迹必须在清理隔离树前落盘',
    );
    assert.ok(
      orchestrator.childrenOf('parent-1').includes(result.sessionId),
      '失败子代同样要进父子树（否则父会话完全看不到它）',
    );
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
