/**
 * 回合级取消语义（M49 取消语义完整性，确定性版）：
 *  A. signal-忽略型模型在取消后完成当前步 ⇒ **步边界断言**必须拦截（M49 接线的本体验证），
 *     回合以 CancelledError 拒绝——绝不产出「完成」结果；
 *  B. 门禁在取消时抛出的 CancelledError 原样透传——不伪造 policy-denial 审计、不补录失败 tool_result。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { AdapterCombinationGuard } from '../../src/embed.ts';

import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { Agent, AutoApproval, ConfigFactory, PassthroughSandbox, Runtime } from '../../src/index.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { CancelledError } from '../../src/kernel/core/loop/cancelledError.ts';
import type { ModelPort, ModelOutput, ModelRequest } from '../../src/contracts/ports/model/model.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { SandboxPort } from '../../src/contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { StoragePort } from '../../src/contracts/ports/memory/storage/storagePort.ts';

process.env.ATTESTKERN_REPO_MAP = '0';

const WS_ROOT = await mkdtemp(join(tmpdir(), 'attestkern-cancel-'));

const toolCallOutput = (): ModelOutput =>
  ({
    text: '',
    toolCalls: [{ id: `call-${String(Math.random())}`, name: 'shell.run', arguments: { cmd: 'echo hi' } }],
    finishReason: 'tool_calls',
    usageTokens: 10,
  }) as unknown as ModelOutput;

/** signal-忽略型模型（本地/mock 形态）：每步都返回工具调用，从不收敛。 */
class SignalIgnoringModel implements ModelPort {
  public readonly name = 'signal-ignoring';
  /** 首步挂起时长（毫秒）：给取消留出确定性落点。 */
  public constructor(private readonly firstStepDelayMs: number = 0) {}

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    if (this.firstStepDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.firstStepDelayMs));
    }
    return toolCallOutput();
  }
}

const buildAgent = async (
  storage: StoragePort,
  model: ModelPort,
  tools: ToolPort,
  approvals: ApprovalPort,
  sandbox: SandboxPort,
): Promise<Agent> => {
  const config = ConfigFactory.build({
    workspaceRoot: WS_ROOT,
    maxSteps: 20,
    model,
    storage,
    tools,
    approvals,
    sandbox,
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    events: new SilentEventPort(),
  });
  return new Agent(await Runtime.createRuntime(config));
};

test('回合取消：signal-忽略型模型完成当前步后，步边界断言拦截（不产出「完成」回合）', async () => {
  let toolExecutions = 0;
  const agent = await buildAgent(
    new MemoryStorage(),
    // 首步挂 120ms：取消（50ms 时发出）确定性落在**回合进行中**。
    new SignalIgnoringModel(120),
    {
      name: 'slow-tools',
      list: () => [{ name: 'shell.run', description: 'run', parameters: { type: 'object', properties: {} } }],
      execute: async (c) => {
        toolExecutions += 1;
        return { callId: c.id, ok: true, output: 'ok' };
      },
    },
    new AutoApproval(),
    new PassthroughSandbox(),
  );
  const sessionId = 'sess-cancel-turn';
  const runPromise = agent.runTask('keep going', undefined, undefined, sessionId);
  await new Promise((resolve) => setTimeout(resolve, 50));
  agent.cancelCurrentRun('user', sessionId);
  // 2026-11-12 M49 接线的本体验证：模型无视 signal 完成第一步后，**取消必须把回合拦下**
  //（runTask 拒绝而非产出「完成」结果）。拒绝形态两类皆可：步边界 CancelledError
  //（assertNotAborted）或模型层 AbortError（signal 在请求边界被检查）——都是取消族；
  // 删除 agent.ts 的 signal 接线（context.signal 恒 undefined）本测试必红
  //（无 signal ⇒ 两种形态都不会发生，回合照常产出结果）。
  await assert.rejects(
    () => runPromise,
    (error: unknown) =>
      error instanceof Error && (error.name === 'CancelledError' || error.name === 'AbortError'),
  );
  // 取消发出（50ms）之后不得再有新工具执行（首步工具可能在取消前已执行 1 次）。
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(toolExecutions <= 1, `no tool execution after cancel: ${String(toolExecutions)}`);
});

test('门禁取消透传：取消在审批门内发生时不伪造 policy-denial 审计', async () => {
  // 审批门直接抛结构化取消（审批等待中会话被 Stop 的形态）。
  const cancelledApproval: ApprovalPort = {
    name: 'cancelled-approval',
    decide: async () => {
      throw new CancelledError('user');
    },
  };
  let executed = false;
  const agent = await buildAgent(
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
  const outcome = await agent
    .runTask('try', undefined, undefined, 'sess-cancel-gate')
    .then(
      (result) => ({ kind: 'result' as const, result }),
      (error: unknown) => ({ kind: 'error' as const, error: error as { name?: string } }),
    );
  // 门禁取消必须以取消形态出回合（结果 aborted 或抛 CancelledError——绝不伪装工具失败）。
  if (outcome.kind === 'result') {
    assert.equal(outcome.result.aborted, true);
  } else {
    assert.equal(outcome.error.name, 'CancelledError');
  }
  // 工具从未执行。
  assert.equal(executed, false);
});
