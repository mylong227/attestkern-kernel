/**
 * 契约测试：取消传播（M10）。
 *
 * 旧行为（2026-11-06 压测复现）：`cancelCurrentRun` 只把取消令牌接到模型 fetch；
 * 工具执行中 / `ask_user` 等待中按停止不会结束回合——工具跑完仍返回 `aborted:false`，
 * `ask_user` 甚至要等有人回答才释放会话锁。
 *
 * 本文件钉死两条：
 *  1. 慢工具执行中取消 ⇒ 回合以 CancelledError 收尾（不等工具跑完）、会话锁释放、无【回合失败】；
 *  2. `ask_user` 等待中取消 ⇒ 同上，且 WorkbenchHub 的挂起提问被清理（UI 不再显示等待输入）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

// 取消链路测试靠真实定时器推进（慢工具 8s + 轮询窗口）：全套件并行负载下单测实测
// 会撞 30s 全局上限（空载 ~15s，负载 >30s）。断言钉不变量不钉时序（R20 教训）——
// 两条用例各放宽上限到 90s（vitest 2.x 经典第三参形式），不放宽任何断言。
const CANCEL_TEST_TIMEOUT_MS = 90_000;

import {
  Agent,
  AutoApproval,
  ConfigFactory,
  MemoryStorage,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
  type ModelPort,
  type ToolPort,
} from '../../src/index.ts';
import { WorkbenchHub } from '../../src/workbench.ts';

/** 轮询直到条件成立（带 deadline，避免固定 sleep 的 flake）。 */
const until = async (condition: () => boolean, timeoutMs = 3_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('until: 条件未在 deadline 内成立');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const runtimeOf = (
  workspaceRoot: string,
  model: ModelPort,
  tools: ToolPort | undefined,
  extra: { userResponder?: WorkbenchHub } = {},
) => {
  const config = ConfigFactory.build({
    workspaceRoot,
    maxSteps: 4,
    model,
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    ...(tools !== undefined ? { tools } : {}),
    ...(extra.userResponder !== undefined ? { userResponder: extra.userResponder } : {}),
  });
  return Runtime.createRuntime(config);
}

test('m10-cancel-tool：慢工具执行中取消立即收尾，会话锁释放，且不记为回合失败', async () => {
  let started = false;
  const slowTool: ToolPort = {
    name: 'slow-tools',
    list: () => [
      { name: 'nop', description: '慢工具', parameters: { type: 'object', properties: {} } },
    ],
    execute: async (call) => {
      started = true;
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return { callId: call.id, ok: true, output: 'too-late' };
    },
  };
  const model: ModelPort = {
    name: 'scripted-tool',
    async generate() {
      return { toolCalls: [{ id: 'c1', name: 'nop', arguments: {} }] };
    },
  };
  const agent = new Agent(runtimeOf(process.cwd(), model, slowTool));
  const run = agent.runTask('跑一个慢工具', undefined, undefined, 'cancel-tool-session');
  await until(() => started);
  const cancelAt = Date.now();
  agent.cancelCurrentRun('user', 'cancel-tool-session');
  await assert.rejects(run, (error: unknown) => (error as Error).name === 'CancelledError');
  const elapsed = Date.now() - cancelAt;
  assert.ok(elapsed < 1_500, `取消后应立即返回（实际 ${String(elapsed)}ms）`);
  assert.deepEqual(agent.runningSessionIds(), [], '取消后会话锁必须释放');
  const events = await agent.eventsOf('cancel-tool-session');
  assert.equal(
    events.some((event) => JSON.stringify(event.payload).includes('【回合失败】')),
    false,
    '用户取消不得写成回合失败',
  );
}, CANCEL_TEST_TIMEOUT_MS);

test('m10-cancel-ask_user：等待回答时取消清理挂起提问并释放会话锁', async () => {
  const hub = new WorkbenchHub();
  // 模型第一次调用 ask_user；若回合未被取消，第二次会返回文本（不应发生）。
  const model: ModelPort = {
    name: 'scripted-ask',
    async generate() {
      return {
        toolCalls: [
          {
            id: 'ask-1',
            name: 'ask_user',
            arguments: { questions: [{ id: 'q1', question: '继续？' }] },
          },
        ],
      };
    },
  };
  const agent = new Agent(runtimeOf(process.cwd(), model, undefined, { userResponder: hub }));
  const run = agent.runTask('问我一个问题', undefined, undefined, 'cancel-ask-session');
  await until(() => hub.pendingAsk('cancel-ask-session') !== undefined);
  const cancelAt = Date.now();
  agent.cancelCurrentRun('timeout', 'cancel-ask-session');
  await assert.rejects(run, (error: unknown) => {
    const cancelled = error as { name?: string; reason?: string };
    assert.equal(cancelled.name, 'CancelledError');
    assert.equal(cancelled.reason, 'timeout', '取消原因必须原样透传（不折叠成 user/parent）');
    return true;
  });
  assert.ok(Date.now() - cancelAt < 1_500, '取消后不应继续等待用户回答');
  assert.equal(hub.pendingAsk('cancel-ask-session'), undefined, '挂起提问必须被清理');
  assert.deepEqual(agent.runningSessionIds(), [], '取消后会话锁必须释放');
}, CANCEL_TEST_TIMEOUT_MS);
