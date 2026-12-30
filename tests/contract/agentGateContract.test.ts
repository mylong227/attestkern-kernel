/**
 * 契约测试：审批 / 沙箱在**真实主循环里**的接线（端到端，只经公开入口）。
 *
 * 端口级单测能证明 `decide()` 返回什么，证明不了「返回 deny 之后工具到底跑没跑」。
 * 本文件用公开 API 装配一个 Agent，模型脚本固定发一条 shell 工具调用，然后断言：
 *  - 被拒 ⇒ 工具**一次都没执行**，且事件流里留下 `ok: false` 的 `tool_result`（模型看得见原因）；
 *  - 被拒 ≠ 回合失败 ⇒ 回合仍收敛出最终文本（拒绝是结果，不是异常）；
 *  - 放行 ⇒ 工具恰好执行一次（对照组，证明断言不是恒真）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type {
  ApprovalPort,
  ModelOutput,
  ModelPort,
  SandboxPort,
  ToolCall,
  ToolPort,
  ToolResult,
} from '../../src/index.ts';
import { AdapterCombinationGuard } from '../../src/embed.ts';
import { AttestKernel, AutoApproval, DenyApproval, MemoryStorage, PassthroughSandbox, PolicySandbox, SilentEventPort } from '../../src/index.ts';
import { TrustedCommandSandbox } from '../fixtures/trustedCommandSandbox.ts';
// 只审计门禁接线：关掉 repo-map（慢且与断言无关）。vitest forks 每文件独立进程，不外溢。
process.env.ATTESTKERN_REPO_MAP = '0';

/** `tool_result` 事件的 payload（EventFactory.toolResult 的形状）。 */
interface ToolResultPayload {
  readonly callId?: string;
  readonly ok?: boolean;
  readonly output?: string;
  readonly error?: string;
}

interface ScenarioResult {
  readonly executed: number;
  readonly toolResults: readonly ToolResultPayload[];
  readonly finalText: string | undefined;
}

/** 跑一次「模型先调 shell、再给最终答案」的回合，返回执行次数与工具结果事件。 */
const runScenario = async (spec: {
  /** 缺省（undefined）时走装配缺省——`m6-approval-default-deny` 断言那是「拒绝」。 */
  readonly approvals?: ApprovalPort | undefined;
  readonly sandbox: (workspaceRoot: string) => SandboxPort;
  readonly command: string;
  /** S1：放权审批 × 非隔离沙箱组合的显式风险承认（组合根裁决逃生门）。 */
  readonly riskAcknowledgement?: 'unsafe-adapter-combination' | undefined;
}): Promise<ScenarioResult> => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-kernel-gate-'));
  let executed = 0;
  const tools: ToolPort = {
    name: 'spy',
    list: () => [
      { name: 'shell', description: 'spy shell', parameters: { type: 'object', properties: {} } },
    ],
    execute: async (call: ToolCall): Promise<ToolResult> => {
      executed += 1;
      return { callId: call.id, ok: true, output: 'executed' };
    },
  };
  let calls = 0;
  const model: ModelPort = {
    name: 'scripted',
    generate: async (): Promise<ModelOutput> => {
      calls += 1;
      return calls === 1
        ? { toolCalls: [{ id: 'c1', name: 'shell', arguments: { command: spec.command } }] }
        : { text: '完成' };
    },
  };
  const storage = new MemoryStorage();
  try {
    const kernel = await AttestKernel.create({
      workspaceRoot,
      maxSteps: 4,
      model,
      storage,
      approvals: spec.approvals,
      minimumIsolation: TrustedCommandSandbox.policy,
      sandbox: new TrustedCommandSandbox(spec.sandbox(workspaceRoot), workspaceRoot),
      config: { tools, events: new SilentEventPort(), riskAcknowledgement: spec.riskAcknowledgement },
      receipts: false,
      telemetry: false,
    });
    const result = await kernel.runTask('跑一条命令').finally(() => kernel.close());
    const events = await storage.load(result.sessionId);
    const toolResults = events
      .filter((event) => event.type === 'tool_result')
      .map((event) => event.payload as ToolResultPayload);
    return { executed, toolResults, finalText: result.finalText };
  } finally {
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

test('缺省审批 = 缺省拒绝：不注入 approvals ⇒ 变更类工具被拒（m6-approval-default-deny）', async () => {
  const outcome = await runScenario({
    // 注意：这里**不传** approvals——盘点（AUDIT §7.1）证实旧缺省是 AutoApproval 全放行，
    // 本用例钉死新缺省：未显式注入审批端口时，一切变更类工具必须被拒绝。
    sandbox: () => new PassthroughSandbox(),
    command: 'echo hi',
  });
  assert.equal(outcome.executed, 0, '未注入审批端口 ⇒ 必须缺省拒绝（fail-closed），而非全放行');
  assert.equal(outcome.toolResults.length, 1);
  assert.equal(outcome.toolResults[0]?.ok, false);
});

test('审批拒绝 ⇒ 工具一次都不执行', async () => {
  const outcome = await runScenario({
    approvals: new DenyApproval(),
    sandbox: () => new PassthroughSandbox(),
    command: 'echo hi',
  });
  assert.equal(outcome.executed, 0, 'deny 之后工具仍被执行 = 审批形同虚设');
});

test('审批拒绝 ⇒ 事件流留下 ok:false 的 tool_result（模型看得见原因）', async () => {
  const outcome = await runScenario({
    approvals: new DenyApproval(),
    sandbox: () => new PassthroughSandbox(),
    command: 'echo hi',
  });
  assert.equal(outcome.toolResults.length, 1, '每笔调用都应落一条结果');
  const [result] = outcome.toolResults;
  assert.equal(result?.ok, false, '被拒的调用必须记为失败');
  assert.ok(
    `${result?.output ?? ''}${result?.error ?? ''}`.length > 0,
    '拒绝必须带可读原因，否则模型会静默重试',
  );
});

test('审批拒绝 ≠ 回合失败：仍能收敛出最终文本', async () => {
  const outcome = await runScenario({
    approvals: new DenyApproval(),
    sandbox: () => new PassthroughSandbox(),
    command: 'echo hi',
  });
  assert.ok((outcome.finalText ?? '').length > 0, '拒绝是工具结果，不应让回合失联');
});

test('审批放行 + 沙箱放行 ⇒ 工具恰好执行一次（对照组）', async () => {
  const outcome = await runScenario({
    approvals: new AutoApproval(),
    sandbox: () => new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    command: 'echo hi',
  });
  assert.equal(outcome.executed, 1);
  assert.equal(outcome.toolResults.length, 1);
  assert.equal(outcome.toolResults[0]?.ok, true);
});

test('沙箱拦截危险命令 ⇒ 工具不执行（即使审批放行）', async () => {
  const outcome = await runScenario({
    approvals: new AutoApproval(),
    sandbox: (workspaceRoot) => new PolicySandbox({ workspaceRoot }),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    command: 'rm -rf /',
  });
  assert.equal(outcome.executed, 0, '沙箱拒绝后命令仍被执行 = 沙箱没接进主循环');
  assert.equal(outcome.toolResults[0]?.ok, false);
});

test('沙箱放行普通命令 ⇒ 工具照常执行（防误杀）', async () => {
  const outcome = await runScenario({
    approvals: new AutoApproval(),
    sandbox: (workspaceRoot) => new PolicySandbox({ workspaceRoot }),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    command: 'echo hi',
  });
  assert.equal(outcome.executed, 1);
  assert.equal(outcome.toolResults[0]?.ok, true);
});
