/**
 * 压力测试：主循环与会话规模（200 步 / 批量工具 / 大载荷）。
 *
 * 用脚本化 ModelPort 驱动（MockModel 只走 2 步，不能用来做规模测试）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, AutoApproval, ConfigFactory, JsonlStorage, MemoryStorage, PassthroughSandbox, Runtime, SilentEventPort, type ModelPort, type ToolPort } from '../../src/index.ts';
/** 每步返回一个工具调用、第 `steps+1` 次返回文本的脚本模型。 */
const scriptedModel = (steps: number, parallelCalls = 1): ModelPort => {
  let calls = 0;
  return {
    name: 'scripted',
    async generate() {
      calls += 1;
      if (calls <= steps) {
        return {
          toolCalls: Array.from({ length: parallelCalls }, (_, index) => ({
            id: `call-${String(calls)}-${String(index)}`,
            name: 'nop',
            arguments: { step: calls, index },
          })),
        };
      }
      return { text: 'done' };
    },
  };
}

/** 只记录调用的工具面（并行/串行不影响结果）。 */
const nopTools = (delayMs = 0): ToolPort => {
  return {
    name: 'nop-tools',
    list: () => [
      {
        name: 'nop',
        description: 'no-op',
        parameters: { type: 'object', properties: {} },
      },
    ],
    execute: async (call) => {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      return { callId: call.id, ok: true, output: 'ok' };
    },
  };
}

/** 造一个最小可跑运行时。 */
const runtimeOf = async (workspaceRoot: string, model: ModelPort, tools: ToolPort, maxSteps: number) => {
  const config = ConfigFactory.build({
    workspaceRoot,
    maxSteps,
    model,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    tools,
  });
  return await Runtime.createRuntime(config);
}

test('stress.agent-200-steps：200 步会话完成且事件数线性（<15s）', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-stress-agent-'));
  try {
    const tool = nopTools();
    const runtime = await runtimeOf(workspaceRoot, scriptedModel(200), tool, 300);
    const started = Date.now();
    const result = await new Agent(runtime).runTask('跑 200 步');
    const elapsed = Date.now() - started;
    assert.ok(result.steps >= 200, `应至少 200 步（实际 ${String(result.steps)}）`);
    assert.ok(result.events.length >= 400, `事件数应 ≥ 400（实际 ${String(result.events.length)}）`);
    assert.notEqual(result.aborted, true);
    assert.ok(elapsed < 15_000, `200 步应远低于 15s（实际 ${String(elapsed)}ms）`);
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('stress.agent-parallel-tools：单步 8 个工具调用全部落到事件流', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-stress-parallel-'));
  try {
    const tool = nopTools(5);
    const runtime = await runtimeOf(workspaceRoot, scriptedModel(1, 8), tool, 10);
    const result = await new Agent(runtime).runTask('并行 8 个调用');
    const toolCalls = result.events.filter((event) => event.type === 'tool_call');
    const toolResults = result.events.filter((event) => event.type === 'tool_result');
    assert.equal(toolCalls.length, 8);
    assert.equal(toolResults.length, 8);
    assert.equal(result.finalText, 'done');
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});

test('stress.jsonl-10mb：10 MiB 字符串精确往返且内存有界', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-stress-big-'));
  try {
    const storage = new JsonlStorage(dir);
    const big = 'x'.repeat(10 * 1024 * 1024);
    const event = {
      id: 'big-1',
      type: 'assistant' as const,
      sessionId: 'big',
      timestamp: '2026-11-06T00:00:00.000Z',
      seq: 1,
      payload: { content: big },
    };
    const before = process.memoryUsage().heapUsed;
    await storage.save('big', [event]);
    const loaded = await storage.load('big');
    assert.equal(loaded.length, 1);
    assert.equal((loaded[0]?.payload as { content?: string }).content, big, '10 MiB 必须逐字节往返');
    const growth = process.memoryUsage().heapUsed - before;
    assert.ok(growth < 200 * 1024 * 1024, `内存增长应 < 200MB（实际 ${String(Math.round(growth / 1024 / 1024))}MB）`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
