/**
 * 契约测试：并行工具批的事件落盘顺序 = 模型调用序（m6-replay-deterministic）。
 *
 * 锁的不变量：**同一步的两个重放，即使工具完成顺序不同，事件流的物理顺序也必须
 * 逐字节一致**——不可复现的记录就是不可复核的记录（2026-11-03 盘点 MAJOR：事件
 * 原按完成序落盘，完成序受调度抖动影响，两次重放产生不同字节序）。
 *
 * 自证（变异判据）：把执行器改回「完成即落盘」（去掉批级 flush）⇒ 两次重放的
 * 工具完成延迟不同 ⇒ 事件序不同 ⇒ 本文件第二、三条断言变红。
 *
 * 只经公开入口（`src/index.ts`）导入。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import type { ModelOutput, ModelPort, SessionEvent, ToolCall, ToolPort } from '../../src/index.ts';
import { Agent, AutoApproval, ConfigFactory, MemoryStorage, PassthroughSandbox, Runtime, SilentEventPort } from '../../src/index.ts';
process.env.ATTESTKERN_REPO_MAP = '0';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 跑一次会话：模型一步发出三个并行读类调用，完成延迟由 `delays` 控制
 * （三次运行的延迟不同 ⇒ 完成序不同），返回事件流的确定投影。
 */
const runOnce = async (delays: readonly [number, number, number]): Promise<string[]> => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-replay-'));
  const storage = new MemoryStorage();
  const toolNames = ['probe_a', 'probe_b', 'probe_c'];
  const tools: ToolPort = {
    name: 'probe-tools',
    list: () =>
      toolNames.map((name) => ({
        name,
        description: 'replay determinism probe',
        parameters: { type: 'object', properties: {} },
      })),
    execute: async (call: ToolCall) => {
      const idx = toolNames.indexOf(call.name);
      await sleep(delays[idx] ?? 0);
      return { callId: call.id, ok: true, output: `done:${call.name}` };
    },
  };
  let step = 0;
  const model: ModelPort = {
    name: 'scripted',
    generate: async (): Promise<ModelOutput> => {
      step += 1;
      if (step === 1) {
        return {
          toolCalls: toolNames.map((name, i) => ({
            id: `call-${String(i + 1)}`,
            name,
            arguments: {},
          })),
        };
      }
      return { text: '完成' };
    },
  };
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 4,
      model,
      storage,
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const result = await new Agent(await Runtime.createRuntime(config)).runTask('重放确定性演练');
    const events: readonly SessionEvent[] = await storage.load(result.sessionId);
    // 事件流的确定性投影：类型 + callId 序列（id/timestamp 是非确定元数据）。
    return events.map(
      (event) =>
        `${event.type}:${String((event.payload as { callId?: string }).callId ?? '-')}`,
    );
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

test('m6-replay-deterministic：不同完成序的两次重放，事件字节序完全一致', async () => {
  // 延迟刻意让两次运行的完成序相反：第一次 c→b→a，第二次 a→c→b。
  const first = await runOnce([30, 15, 5]);
  const second = await runOnce([5, 30, 15]);
  assert.deepEqual(first, second, '同一步的两个重放事件序必须一致（model-order，非完成序）');
});

test('事件序等于模型调用序（probe_a → probe_b → probe_c 的 tool_call/tool_result 交错对）', async () => {
  const events = await runOnce([30, 15, 5]);
  const toolEvents = events.filter((e) => e.startsWith('tool_call:') || e.startsWith('tool_result:'));
  // 模型序：a,b,c。批级 flush 后每个调用的 tool_call+tool_result 相邻成对且按模型序排列。
  assert.deepEqual(toolEvents, [
    'tool_call:call-1',
    'tool_result:call-1',
    'tool_call:call-2',
    'tool_result:call-2',
    'tool_call:call-3',
    'tool_result:call-3',
  ]);
});

test('完成延迟不影响配对完整性（防误杀：延迟反转不丢事件）', async () => {
  const events = await runOnce([5, 30, 15]);
  const results = events.filter((e) => e.startsWith('tool_result:'));
  assert.equal(results.length, 3, '三个调用必须各有一条结果事件');
});
