/**
 * 覆盖率补测（域 D / core）：`WorkflowMemoryRecorder`。
 *
 * 覆盖目标：事件流倒扫取任务、只记成功收敛且工具步数 ≥2 的 workflow、
 * 目标摘要四种字段（path/command/url/candidates）、12 条上限、
 * prime 的无任务/无召回/异常吞掉与 8 条步骤截断。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { WorkflowMemoryEntry } from '../../../src/contracts/ports/memory/workflowMemory/workflowMemoryEntry.ts';
import type { WorkflowMemoryPort } from '../../../src/contracts/ports/memory/workflowMemory/workflowMemoryPort.ts';
import { WorkflowMemoryRecorder } from '../../../src/kernel/core/workflowMemoryRecorder.ts';

/** 可编程的 workflow memory 桩。 */
class StubWorkflowMemory implements WorkflowMemoryPort {
  public readonly remembered: Array<{ task: string; steps: readonly string[] }> = [];
  public recallResult: readonly WorkflowMemoryEntry[] = [];
  public recallThrows = false;
  public rememberThrows = false;

  public async remember(task: string, steps: readonly string[]): Promise<void> {
    if (this.rememberThrows) throw new Error('remember failed');
    this.remembered.push({ task, steps });
  }

  public async recall(): Promise<readonly WorkflowMemoryEntry[]> {
    if (this.recallThrows) throw new Error('recall failed');
    return this.recallResult;
  }
}

/** 造一条会话事件。 */
const eventOf = (type: SessionEvent['type'], payload: unknown): SessionEvent => ({
  id: `evt-${type}`,
  type,
  sessionId: 'sess-wf',
  timestamp: '2026-12-06T00:00:00.000Z',
  payload,
});

test('taskOf：倒扫跳过非 user 事件与空白内容', () => {
  const events = [
    eventOf('user', { content: '旧任务' }),
    eventOf('assistant', '中间'),
    eventOf('user', { content: '   ' }),
    eventOf('user', { content: ' 最新任务 ' }),
  ];
  assert.equal(WorkflowMemoryRecorder.taskOf(events), '最新任务');
  assert.equal(WorkflowMemoryRecorder.taskOf([eventOf('assistant', 'x')]), undefined);
  assert.equal(WorkflowMemoryRecorder.taskOf([eventOf('user', { content: 42 })]), undefined);
});

test('prime：无任务/无召回/异常都返回 undefined，有召回时最多 8 步', async () => {
  const memory = new StubWorkflowMemory();
  const recorder = new WorkflowMemoryRecorder(memory);
  assert.equal(await recorder.prime(undefined), undefined);

  assert.equal(await recorder.prime('任务'), undefined);

  memory.recallResult = [
    {
      id: 'w1',
      task: '任务',
      steps: Array.from({ length: 12 }, (_, index) => `step${String(index)}`),
      at: '2026-12-06T00:00:00.000Z',
    },
  ];
  const text = await recorder.prime('任务');
  assert.ok(text?.includes('step0'));
  assert.ok(!text?.includes('step8'));

  memory.recallThrows = true;
  assert.equal(await recorder.prime('任务'), undefined);
});

test('capture：只记成功且步骤 ≥2，摘要按 path/command/url/candidates 优先', async () => {
  const memory = new StubWorkflowMemory();
  const recorder = new WorkflowMemoryRecorder(memory);

  // 失败收敛 / 无任务：不记。
  await recorder.capture('任务', [], false);
  await recorder.capture(undefined, [], true);
  assert.equal(memory.remembered.length, 0);

  const events = [
    eventOf('user', { content: '任务' }),
    eventOf('tool_call', { name: 'read_file', args: { path: 'src/a.ts' } }),
    eventOf('tool_call', { name: 'shell', args: { command: 'npm test' } }),
    eventOf('tool_call', { name: 'fetch', args: { url: 'https://example.test' } }),
    eventOf('tool_call', { name: 'apply_patch', args: { candidates: ['src/b.ts', 2] } }),
    eventOf('tool_call', { name: 'apply_patch', args: { candidates: [1, 'src/c.ts'] } }),
    eventOf('tool_call', { name: 'unknown_name', args: { path: 'ignored' } }),
    eventOf('tool_call', { name: '', args: {} }),
    eventOf('tool_call', { name: 'no_args' }),
  ];
  await recorder.capture('任务', events, true);
  assert.equal(memory.remembered.length, 1);
  assert.equal(memory.remembered[0]?.task, '任务');
  const steps = memory.remembered[0]?.steps ?? [];
  assert.ok(steps.includes('read_file src/a.ts'));
  assert.ok(steps.includes('shell npm test'));
  assert.ok(steps.includes('fetch https://example.test'));
  assert.ok(steps.includes('apply_patch patch:src/b.ts'));
  assert.ok(steps.includes('apply_patch patch:src/c.ts'));
  // 未识别目标 ⇒ 只记名称；空名称跳过。
  assert.ok(steps.includes('no_args'));
  assert.ok(!steps.includes(''));

  // 步骤不足 2 条：不记。
  memory.remembered.length = 0;
  await recorder.capture('任务', [eventOf('tool_call', { name: 'only_one', args: {} })], true);
  assert.equal(memory.remembered.length, 0);

  // 写入异常被吞掉（记忆是增强，不是主状态）。
  memory.rememberThrows = true;
  await assert.doesNotReject(() =>
    recorder.capture(
      '任务',
      [
        eventOf('tool_call', { name: 'a', args: {} }),
        eventOf('tool_call', { name: 'b', args: {} }),
      ],
      true,
    ),
  );
});

test('capture：步骤上限 12 条', async () => {
  const memory = new StubWorkflowMemory();
  const recorder = new WorkflowMemoryRecorder(memory);
  const events = Array.from({ length: 20 }, (_, index) =>
    eventOf('tool_call', { name: 'write_file', args: { path: `f${String(index)}` } }),
  );
  await recorder.capture('任务', events, true);
  assert.equal(memory.remembered[0]?.steps.length, 12);
});
