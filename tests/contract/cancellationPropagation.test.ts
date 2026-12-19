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
 *
 * 判据钉不变量、不钉时序（R20 教训），且不依赖机器快慢：
 *  - 「不等工具跑完」用事实判定：回合收尾时慢工具的定时器还没触发。不是「多少毫秒内返回」。
 *  - 等工具开始执行用 Promise 信号，不靠轮询 + 短 deadline（全套件并行负载下短 deadline 会误红）。
 *  - 用例上限仍放宽到 90s：只兜「取消根本没生效」这种真失败，不放宽任何断言。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

const CANCEL_TEST_TIMEOUT_MS = 90_000;

/** 慢工具的自然结束时间：远大于任何合理的取消延迟。用例收尾时清掉，不拖住进程。 */
const SLOW_TOOL_MS = 30_000;

/** 等 hub 登记挂起提问的上限：只兜「提问根本没发生」，给足并行负载的余量。 */
const PENDING_ASK_TIMEOUT_MS = 60_000;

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
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { WorkbenchHub } from '../../src/workbench.ts';
/** 轮询直到条件成立（带 deadline，避免固定 sleep 的 flake）。 */
const until = async (condition: () => boolean, timeoutMs: number): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('until: 条件未在 deadline 内成立');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const runtimeOf = async (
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
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    ...(tools !== undefined ? { tools } : {}),
    ...(extra.userResponder !== undefined ? { userResponder: extra.userResponder } : {}),
  });
  return await Runtime.createRuntime(config);
};

test('m10-cancel-tool：慢工具执行中取消立即收尾，会话锁释放，且不记为回合失败', async () => {
  let signalStarted = (): void => undefined;
  /** 工具已开始执行的信号（不靠轮询）。 */
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  let slowTimer: NodeJS.Timeout | undefined;
  let slowFinished = false;
  const slowTool: ToolPort = {
    name: 'slow-tools',
    list: () => [
      { name: 'nop', description: '慢工具', parameters: { type: 'object', properties: {} } },
    ],
    execute: async (call) => {
      signalStarted();
      await new Promise<void>((resolve) => {
        slowTimer = setTimeout(() => {
          slowFinished = true;
          resolve();
        }, SLOW_TOOL_MS);
      });
      return { callId: call.id, ok: true, output: 'too-late' };
    },
  };
  const model: ModelPort = {
    name: 'scripted-tool',
    async generate() {
      return { toolCalls: [{ id: 'c1', name: 'nop', arguments: {} }] };
    },
  };
  // 独立工作区：授权台账按 workspaceRoot + sessionId 落盘，固定 session 不能复用 cwd（跨运行重复签发会 fail-closed）。
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cancel-tool-'));
  const agent = new Agent(await runtimeOf(workspace, model, slowTool));
  const run = agent.runTask('跑一个慢工具', undefined, undefined, 'cancel-tool-session');
  try {
    await started;
    agent.cancelCurrentRun('user', 'cancel-tool-session');
    // 回合若不响应取消，会一直等到慢工具自然结束（30s）后才收尾——断言照样变红，只是慢。
    await assert.rejects(run, (error: unknown) => (error as Error).name === 'CancelledError');
    assert.equal(slowFinished, false, '回合必须在工具跑完之前收尾：取消没有等工具');
    assert.deepEqual(agent.runningSessionIds(), [], '取消后会话锁必须释放');
    const events = await agent.eventsOf('cancel-tool-session');
    assert.equal(
      events.some((event) => JSON.stringify(event.payload).includes('【回合失败】')),
      false,
      '用户取消不得写成回合失败',
    );
  } finally {
    clearTimeout(slowTimer);
    // 断言失败时也不留下运行中的回合。
    await run.catch(() => undefined);
    await rm(workspace, { recursive: true, force: true });
  }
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
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-cancel-ask-'));
  const agent = new Agent(await runtimeOf(workspace, model, undefined, { userResponder: hub }));
  const run = agent.runTask('问我一个问题', undefined, undefined, 'cancel-ask-session');
  try {
    await until(() => hub.pendingAsk('cancel-ask-session') !== undefined, PENDING_ASK_TIMEOUT_MS);
    agent.cancelCurrentRun('timeout', 'cancel-ask-session');
    // 没有人回答这个提问：回合能在这里收尾，本身就说明取消没有继续等待用户回答
    // （取消不生效时会一直挂到用例上限 90s 而变红）。
    await assert.rejects(run, (error: unknown) => {
      const cancelled = error as { name?: string; reason?: string };
      assert.equal(cancelled.name, 'CancelledError');
      assert.equal(cancelled.reason, 'timeout', '取消原因必须原样透传（不折叠成 user/parent）');
      return true;
    });
    assert.equal(hub.pendingAsk('cancel-ask-session'), undefined, '挂起提问必须被清理');
    assert.deepEqual(agent.runningSessionIds(), [], '取消后会话锁必须释放');
  } finally {
    // 断言失败时也不留下运行中的回合。
    await run.catch(() => undefined);
    await rm(workspace, { recursive: true, force: true });
  }
}, CANCEL_TEST_TIMEOUT_MS);
