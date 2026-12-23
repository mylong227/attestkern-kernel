/**
 * 契约测试：检查点回滚不擦审计历史（2026-11-03 盘点 BLOCKER 修复）。
 *
 * 锁的是**日志层与投影层**三条不变量：
 *  - 日志层：回滚成功后，事件流里每个 `tool_result` 的 callId 都能在其前方的
 *    `tool_call` 事件里找到（否则投影出悬空 tool 消息 → 厂商端点 HTTP 400）；
 *  - 墓碑层：`rollback` 事件（自包含审计）必须存在于截断后的链尾——「发生过回滚」
 *    本身不能因为回滚而消失；
 *  - 投影层：回滚之后模型的下一轮请求里不存在 `toolCallId` 无前驱 `assistant(tool_calls)`
 *    响应的 tool 消息；且回滚事实以 user 说明回灌（模型知道状态已回退，不会原地重发）。
 *
 * 旧实现（修复前）：`CheckpointManager.rollback` 截断事件流后，执行器才追加自己的
 * `tool_result` ⇒ 日志留下 callId 无前驱的结果事件，且模型不知发生过回滚。
 * 去掉执行器的抑制分支（变异）⇒ 本文件的配对断言变红（自证）。
 *
 * 只经公开入口（`src/index.ts`）导入；checkpoint/rollback 走默认注册表
 * （`SupportTools.governance` 对二者无条件注册），`shell` 充当回滚前活动。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import type { ModelMessage, ModelOutput, ModelPort, SessionEvent } from '../../src/index.ts';
import { Agent, AutoApproval, ConfigFactory, MemoryStorage, PassthroughSandbox, Runtime, SilentEventPort } from '../../src/index.ts';
// 门禁接线与断言无关；repo-map 在临时目录上又慢又不稳定，关闭。
process.env.ATTESTKERN_REPO_MAP = '0';

/** 模型收到的每轮主循环投影（generate 的 messages 快照），供投影层断言。 */
let observedRequests: readonly (readonly ModelMessage[])[] = [];

/** 跑一次「检查点 → 制造活动 → 回滚 → 收敛」的会话，返回会话事件与模型看到的全部投影。 */
const runRollbackScenario = async (): Promise<{
  readonly events: readonly SessionEvent[];
}> => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-rollback-'));
  const storage = new MemoryStorage();
  let step = 0;
  const model: ModelPort = {
    name: 'scripted',
    generate: async (request): Promise<ModelOutput> => {
      // 只捕获**主循环**投影：回合结束后 closeTurn 的记忆蒸馏也走模型端口，
      // 但不带工具 spec——用 tools 非空区分，避免把抽取器请求误当主循环投影。
      if (request.tools.length > 0) {
        observedRequests = [...observedRequests, request.messages];
      }
      step += 1;
      if (step === 1) {
        return {
          toolCalls: [{ id: 'c-cp', name: 'checkpoint', arguments: { label: 'cp1' } }],
        };
      }
      if (step === 2) {
        return {
          toolCalls: [{ id: 'c-sh', name: 'shell', arguments: { command: 'echo marker' } }],
        };
      }
      if (step === 3) {
        return { toolCalls: [{ id: 'c-rb', name: 'rollback', arguments: {} }] };
      }
      return { text: '完成' };
    },
  };
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 8,
      model,
      storage,
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    });
    const result = await new Agent(await Runtime.createRuntime(config)).runTask('演练检查点回滚');
    return { events: await storage.load(result.sessionId) };
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

test('回滚成功后：链尾存在自包含 rollback 墓碑（审计流没有看不见的步骤）', async () => {
  observedRequests = [];
  const { events } = await runRollbackScenario();
  const tombstones = events.filter((event) => event.type === 'rollback');
  assert.equal(tombstones.length, 1, '成功回滚必须恰好落一条墓碑事件');
  const payload = tombstones[0]?.payload as { callId?: string; ok?: boolean; note?: string };
  assert.equal(payload.ok, true);
  assert.match(String(payload.note), /已回滚到检查点/);
  assert.equal(payload.callId, 'c-rb');
});

test('回滚成功后：每个 tool_result 的 callId 都有前驱 tool_call（投影合法性）', async () => {
  observedRequests = [];
  const { events } = await runRollbackScenario();
  const callIds = new Set<string>();
  for (const event of events) {
    if (event.type === 'tool_call') {
      callIds.add(String((event.payload as { callId?: string }).callId));
    }
    if (event.type === 'tool_result') {
      const callId = String((event.payload as { callId?: string }).callId);
      assert.ok(
        callIds.has(callId),
        `tool_result(callId=${callId}) 无前驱 tool_call——回滚擦掉了自己的历史`,
      );
    }
  }
});

test('回滚截断语义保留：回滚前制造的 shell 调用事件随快照被撤回', async () => {
  observedRequests = [];
  const { events } = await runRollbackScenario();
  const shellCalls = events.filter(
    (event) =>
      event.type === 'tool_call' && (event.payload as { name?: string }).name === 'shell',
  );
  assert.equal(shellCalls.length, 0, '回滚应把检查点之后的调用事件截断（时间旅行语义）');
});

test('投影层：回滚后模型下一轮无悬空 tool 消息，且回滚说明以 user 消息回灌', async () => {
  observedRequests = [];
  await runRollbackScenario();
  assert.ok(observedRequests.length >= 4, '模型至少被调用 4 轮');
  const final = observedRequests[observedRequests.length - 1] ?? [];
  for (let i = 0; i < final.length; i++) {
    const message = final[i];
    if (message === undefined || message.role !== 'tool') continue;
    const predecessor = final[i - 1];
    assert.ok(
      predecessor !== undefined &&
        predecessor.role === 'assistant' &&
        (predecessor.toolCalls ?? []).some((tc) => tc.id === message.toolCallId),
      `第 ${String(i)} 条 tool 消息（callId=${String(message.toolCallId)}）无配对前驱 assistant(tool_calls)`,
    );
  }
  const rollbackNotes = final.filter(
    (message) =>
      message.role === 'user' && String(message.content).includes('已回滚到检查点'),
  );
  assert.ok(rollbackNotes.length >= 1, '回滚事实必须以 user 说明回灌给模型');
});
