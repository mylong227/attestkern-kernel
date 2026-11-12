/**
 * 回合级取消语义（M49 取消语义完整性）：
 *  A. 会话取消后 signal-忽略型模型的回合不再产出「完成」结果（回合起点/步边界断言生效）；
 *  B. 门禁在取消时抛出的 CancelledError 原样透传——不伪造 policy-denial 审计、不补录失败 tool_result。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { Agent, AutoApproval, ConfigFactory, PassthroughSandbox, Runtime } from '../../src/index.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { CancelledError } from '../../src/kernel/core/loop/cancelledError.ts';
import type { ModelPort, ModelOutput, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool.ts';
import type { StoragePort } from '../../src/contracts/ports/memory/storage.ts';

process.env.OMNI_REPO_MAP = '0';

const WS_ROOT = await mkdtemp(join(tmpdir(), 'omni-cancel-'));

/** 忽略 signal 的模型（本地/mock 形态）：每个请求返回一个工具调用，文本永不收敛。 */
class SignalIgnoringModel implements ModelPort {
  public readonly name = 'signal-ignoring';
  private count = 0;

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    this.count += 1;
    return {
      text: '',
      toolCalls: [
        { id: `call-${String(this.count)}`, name: 'shell.run', arguments: { cmd: 'echo hi' } },
      ],
      finishReason: 'tool_calls',
      usageTokens: 10,
    } as unknown as ModelOutput;
  }
}

const buildAgent = (
  storage: StoragePort,
  model: ModelPort,
  tools: ToolPort,
  approvals: ApprovalPort,
  sandbox: SandboxPort,
): Agent => {
  const config = ConfigFactory.build({
    workspaceRoot: WS_ROOT,
    maxSteps: 5,
    model,
    storage,
    tools,
    approvals,
    sandbox,
    events: new SilentEventPort(),
  });
  return new Agent(Runtime.createRuntime(config));
};

test('回合取消：Stop 后 signal-忽略型模型不再产出「完成」回合', async () => {
  const agent = buildAgent(
    new MemoryStorage(),
    new SignalIgnoringModel(),
    {
      name: 'slow-tools',
      list: () => [{ name: 'shell.run', description: 'run', parameters: { type: 'object', properties: {} } }],
      execute: async (c) => ({ callId: c.id, ok: true, output: 'ok' }),
    },
    new AutoApproval(),
    new PassthroughSandbox(),
  );
  const sessionId = 'sess-cancel-turn';
  const runPromise = agent.runTask('keep going', undefined, undefined, sessionId);
  // 第一步工具启动后取消会话（回合仍在跑）。
  await new Promise((resolve) => setTimeout(resolve, 50));
  agent.cancelCurrentRun('user', sessionId);
  const result = await runPromise;
  // 2026-11-11 修复点复活验证：回合不得报告「正常完成且收敛」。
  assert.notEqual(result.aborted, false, 'cancelled turn must be reported as aborted');
});

test('门禁取消透传：取消在审批门内发生时不伪造 policy-denial 审计', async () => {
  // 审批门直接抛结构化取消（审批等待中会话被 Stop 的形态）。
  const cancelledApproval: ApprovalPort = {
    name: 'cancelled-approval',
    decide: async () => {
      // 审批等待中会话被 Stop 的形态：门禁以结构化取消表达中止。
      throw new CancelledError('user');
    },
  };
  let executed = false;
  const agent = buildAgent(
    new MemoryStorage(),
    new SignalIgnoringModel(),
    {
      name: 'gated-tools',
      list: () => [{ name: 'shell.run', description: 'run', parameters: { type: 'object', properties: {} } }],
      execute: async (c) => {
        executed = true;
        return { callId: c.id, ok: true, output: 'ok' };
      },
    },
    cancelledApproval,
    new PassthroughSandbox(),
  );
  const sessionId = 'sess-cancel-gate';
  const runPromise = agent.runTask('try', undefined, undefined, sessionId).then(
    (result) => ({ kind: 'result' as const, result }),
    (error: unknown) => ({ kind: 'error' as const, error }),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  agent.cancelCurrentRun('user', sessionId);
  const outcome = await runPromise;
  // 回合以取消收尾（结果 aborted 或抛 CancelledError——绝不伪装成 policy-denial 工具失败）。
  if (outcome.kind === 'result') {
    assert.notEqual(outcome.result.aborted, false);
  } else {
    assert.equal((outcome.error as { name?: string }).name, 'CancelledError');
  }
  // 工具从未执行。
  assert.equal(executed, false);
});
