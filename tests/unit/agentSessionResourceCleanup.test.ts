/**
 * Agent 会话资源在「登记后、进 try 前」抛错时也必须回收（2026-11-10 内存审计回归）。
 *
 * `sessions.open()` 会登记三处进程级资源（liveEventSources / rewind / running），而
 * `buildTurnRunner` 会调用注入端口（`completionGateFactory` 等）。旧实现把 open + build
 * 放在 try 之外 ⇒ 端口抛错时三处登记永不注销：会话永久「已有回合在跑」（不能再 resume），
 * 且 liveEventSources 的闭包钉住整份事件数组。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { AdapterCombinationGuard } from '../../src/embed.ts';
import { Agent, AutoApproval, ConfigFactory, MemoryStorage, PassthroughSandbox, Runtime, SilentEventPort, type ModelPort, type ToolPort } from '../../src/index.ts';
/** 最小模型：总是回一句文本。 */
const model: ModelPort = {
  name: 'stub',
  generate: async () => ({ text: 'done' }),
};

/** 最小工具面：没有任何工具。 */
const tools: ToolPort = {
  name: 'empty-tools',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

test('completionGateFactory 抛错后：在跑登记释放，同一会话可再次 resume', async () => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-agent-cleanup-'));
  try {
    const config = ConfigFactory.build({
      workspaceRoot,
      maxSteps: 3,
      model,
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      tools,
    });
    const runtime = await Runtime.createRuntime(config);
    const mutable = runtime as unknown as { completionGateFactory?: unknown };
    mutable.completionGateFactory = (): never => {
      throw new Error('gate boom');
    };
    const agent = new Agent(runtime);
    await assert.rejects(
      () => agent.runTask('第一次会失败', undefined, undefined, 'sess-cleanup'),
      /gate boom/u,
    );
    assert.deepEqual(agent.runningSessionIds(), [], '失败出口必须释放在跑登记');

    // 登记若泄漏，resume 会因「该会话已有回合在跑」直接抛错。
    mutable.completionGateFactory = undefined;
    const resumed = await agent.resume('sess-cleanup', '第二次应当成功');
    assert.equal(resumed.finalText, 'done');
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
});
