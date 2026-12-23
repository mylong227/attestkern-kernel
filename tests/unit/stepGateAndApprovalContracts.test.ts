/**
 * CR5（批次 I）门禁/审批契约判据：
 *  - R4/p11-3：共形放行装饰器不得自动放行 CapFlow 确认门（污点绝对面只由真人/宿主裁决）；
 *  - R4/p11-4：确认门的等待上限取自 `ToolGateOptions.approvalTimeoutMs`（单一来源）；
 *  - R4/p11-5：资源域锁「等待超时」与「等待被取消」分开归因，且带机读码标记；
 *  - R4/p11-6：`hookContext.target` 与审批/沙箱同一口径（`ToolTargets` 单一真源）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { StepToolCapflow } from '../../src/kernel/core/stepToolCapflow.ts';
import { LegacyStepBindings } from '../../src/kernel/composition/legacyStepBindings.ts';
import { ToolCallAuditTrail } from '../../src/kernel/core/loop/toolCallAuditTrail.ts';
import { ToolCallPairing } from '../../src/kernel/core/loop/toolCallPairing.ts';
import { ResourceLockFailure } from '../../src/kernel/core/loop/resourceLockFailure.ts';
import { CalibratedApprovalPort } from '../../src/kernel/core/loop/stepCalibratedApproval/calibratedApprovalPort.ts';
import { ToolRiskScorerPort } from '../../src/kernel/security/toolRiskScorerPort.ts';
import { ContextTaintEvaluator } from '../../src/kernel/security/contextTaintEvaluator.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { APPROVAL_SOURCE_CAPFLOW_CONFIRM } from '../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { AutonomyCalibrator } from '../../src/kernel/security/autonomyCalibrator.ts';
import { LockError } from '../../src/foundation/concurrency/lockError.ts';
import type { ApprovalDecision } from '../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { CapFlowDecision } from '../../src/contracts/ports/security/capflow/capFlowDecision.ts';
import type { CapFlowPort } from '../../src/contracts/ports/security/capflow/capFlowPort.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import type { StepAccountingDeps } from '../../src/kernel/core/stepTypes/stepAccountingDeps.ts';
import type { ToolCapflowDeps } from '../../src/kernel/core/stepTypes/toolCapflowDeps.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import type { RecordableToolResult } from '../../src/kernel/core/loop/toolCallPairing.ts';

const SESSION = 's-gate-contracts';

/** 可编程审批端口：记录调用并按需返回。 */
class StubApproval implements ApprovalPort {
  public readonly name = 'stub';
  public calls = 0;
  public constructor(private readonly answer: ApprovalDecision) {}
  public async decide(_request: ApprovalRequest): Promise<ApprovalDecision> {
    this.calls += 1;
    return this.answer;
  }
}

/** 永不返回的审批端口（超时用例）。 */
class PendingApproval implements ApprovalPort {
  public readonly name = 'pending';
  public calls = 0;
  public decide(_request: ApprovalRequest): Promise<ApprovalDecision> {
    this.calls += 1;
    return new Promise<ApprovalDecision>(() => undefined);
  }
}

/** 预置校准器：40 条全 benign 只读单元 ⇒ 阈值被校准到最高分，普通审批会被统计放行。 */
const calibratedPortOf = (inner: ApprovalPort): CalibratedApprovalPort => {
  const port = new CalibratedApprovalPort(inner, {
    riskScorer: new ToolRiskScorerPort(), taint: new ContextTaintEvaluator(),
    calibrator: new AutonomyCalibrator(
      { READ_ONLY: { alpha: 0.05 }, STATE_MUTATING: { alpha: 0.02 }, PRIVILEGED_ACTUATE: { alpha: 0.01 } },
      40,
    ),
  });
  for (let index = 0; index < 40; index += 1) {
    port.observe('READ_ONLY', 0.9, 0);
  }
  return port;
};

const requestOf = (toolName: string, callId = 'call-1'): ApprovalRequest => ({
  sessionId: 's1',
  callId,
  toolName,
  target: toolName,
  args: {},
});

test('R4/p11-3：CapFlow 确认门不被共形放行装饰器自动放行（裁决必须来自内层/真人）', async () => {
  const inner = new StubApproval('deny');
  const port = calibratedPortOf(inner);
  // 对照：普通门禁审批（无 source 标注）风险分低于阈值 ⇒ 统计放行，不咨询内层。
  assert.equal(await port.decide(requestOf(TOOL_NAMES.readFile)), 'allow');
  assert.equal(inner.calls, 0, '普通审批被共形放行（对照基线）');
  // 确认门：来源标注为 capflow-confirm ⇒ 必须穿透到内层，且**不产生**共形证据。
  const verdict = await port.decide({
    ...requestOf(TOOL_NAMES.readFile, 'call-confirm'),
    source: APPROVAL_SOURCE_CAPFLOW_CONFIRM,
  });
  assert.equal(verdict, 'deny', '确认门裁决取自内层审批端口，不被统计放行覆盖');
  assert.equal(inner.calls, 1, '确认门必须真的咨询内层（真人/宿主）');
  assert.equal(
    port.takeEvidence('s1', 'call-confirm'),
    undefined,
    '确认门不得留下「带共形证据的 approved」记录（审计面看不出本该问人）',
  );
});

/** 造一个只做能力裁决的 capflow 端口（无指令信道/继承标记）。 */
const capflowOf = (decision: CapFlowDecision): CapFlowPort =>
  ({ assess: (): CapFlowDecision => decision }) as unknown as CapFlowPort;

/** 造 StepToolCapflow（确认门直连用例；gate 只提供审批等待上限）。 */
const capflowRigOf = (
  approvals: ApprovalPort,
  approvalTimeoutMs: number | undefined,
): StepToolCapflow => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), SESSION);
  const deps = {
    recorder,
    approvals,
    approvalSuspend: false,
    ...(approvalTimeoutMs !== undefined
      ? { gate: { approvalTimeoutMs, gate: async () => undefined } }
      : {}),
  } as unknown as ToolCapflowDeps & StepAccountingDeps;
  const pairing = new ToolCallPairing(recorder);
  const auditTrail = new ToolCallAuditTrail(deps);
  const capflow = capflowOf({ blocked: false, requireApproval: true, ruleId: 'cfi-test' });
  return new StepToolCapflow(deps, pairing, auditTrail, 64, capflow);
};

const callOf = (name: string): ToolCall => ({ id: 'call-1', name, arguments: {} });

test('R4/p11-4：确认门等待上限取自 ToolGate 配置——短超时快速拒绝，0 表示「只等人」', async () => {
  // ① 门禁配 20ms：确认门必须在 ~20ms 内按 deny 收口（旧实现硬编码 300s，用例会挂死）。
  const shortGate = new PendingApproval();
  const startedAt = Date.now();
  const denied = await capflowRigOf(shortGate, 20).blocked(callOf(TOOL_NAMES.shell), SESSION);
  const elapsed = Date.now() - startedAt;
  assert.equal(denied, true, '审批超时按拒绝处理');
  assert.equal(shortGate.calls, 1);
  assert.ok(elapsed < 2_000, `必须按配置的 20ms 超时收口（实际 ${String(elapsed)}ms）`);

  // ② 门禁配 0（关闭时间限制）：确认门只等人——审批稍后 allow 时必须被采纳（旧实现 5 分钟才 deny）。
  const slowAllow: ApprovalPort = {
    name: 'slow-allow',
    decide: (): Promise<ApprovalDecision> =>
      new Promise<ApprovalDecision>((resolve) => setTimeout(() => resolve('allow'), 10)),
  };
  const approved = await capflowRigOf(slowAllow, 0).blocked(callOf(TOOL_NAMES.shell), SESSION);
  assert.equal(approved, false, '0 = 不按时间拒绝，等到的 allow 必须生效');
});

test('R4/p11-5：资源域锁超时归因为「获取失败」并带机读码，不再谎称「等待被取消」', () => {
  const timeout = ResourceLockFailure.textOf(
    TOOL_NAMES.browserAct,
    new LockError('timeout', '超时（browser 资源域，上限 120000ms）：其他会话正在占用该资源'),
  );
  assert.equal(ResourceLockFailure.codeOf(new LockError('timeout', 'x')), 'timeout');
  assert.match(timeout, /\[timeout\]/u, '机读码标记');
  assert.match(timeout, /资源域获取失败/u);
  assert.doesNotMatch(timeout, /等待被取消/u, '超时不得归因为用户取消');

  const cancelled = ResourceLockFailure.textOf(TOOL_NAMES.browserAct, new LockError('aborted', '已中止'));
  assert.equal(ResourceLockFailure.codeOf(new LockError('aborted', 'x')), 'cancelled');
  assert.match(cancelled, /\[cancelled\]/u);
  assert.match(cancelled, /等待被取消/u);

  const other = ResourceLockFailure.textOf(TOOL_NAMES.browserAct, new Error('boom'));
  assert.equal(ResourceLockFailure.codeOf(new Error('boom')), 'failed');
  assert.match(other, /\[failed\]/u);
});

test('R4/p11-5：执行器把锁超时写成配对失败结果（机读码 + 未执行原因）', async () => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), SESSION);
  const deps = {
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    recorder,
    gate: { gate: async (): Promise<undefined> => undefined },
    toolResourceGate: {
      acquire: async (): Promise<never> => {
        throw new LockError('timeout', '超时（browser 资源域，上限 120000ms）：其他会话正在占用该资源');
      },
    },
  } as unknown as StepRunnerDeps;
  const executor = LegacyStepBindings.tools(deps);
  await executor.run(
    [{ id: 'call-lock', name: TOOL_NAMES.browserAct, arguments: { action: 'goto', url: 'https://example.com' } }],
    { sessionId: SESSION, workspaceRoot: process.cwd() } as unknown as ToolContext,
  );
  const result = recorder.allEvents().find((event) => event.type === 'tool_result');
  assert.ok(result !== undefined, '锁失败必须补配对 tool_result');
  const payload = result.payload as { ok: boolean; error?: string; errorCode?: string };
  assert.equal(payload.ok, false);
  assert.match(String(payload.error ?? ''), /\[timeout\]/u, '模型可见文案带机读码');
  assert.match(String(payload.error ?? ''), /本次工具未执行|资源域获取失败/u);
  assert.doesNotMatch(String(payload.error ?? ''), /等待被取消/u);
  assert.equal(payload.errorCode, 'timeout', '事件流里的机读码 = timeout（不是文案匹配）');
});

test('R4/p11-6：钩子看到的目标与审批同口径（write_file 的伪 command 不得覆盖 path）', async () => {
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), SESSION);
  const seenTargets: string[] = [];
  const deps = {
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    recorder,
    gate: { gate: async (): Promise<undefined> => undefined },
    tools: {
      list: (): readonly never[] => [],
      execute: async (call: ToolCall): Promise<RecordableToolResult> => {
        seenTargets.push('executed');
        return { callId: call.id, ok: false, error: '执行体桩：不起真实写' };
      },
    },
    hooks: {
      add: (): void => undefined,
      pre: async (context: { readonly target: string }): Promise<void> => {
        seenTargets.push(context.target);
      },
      post: async (): Promise<void> => undefined,
    },
    repoMapContext: { invalidate: (): void => undefined },
  } as unknown as StepRunnerDeps;
  const executor = LegacyStepBindings.tools(deps);
  await executor.run(
    [
      {
        id: 'call-write',
        name: TOOL_NAMES.writeFile,
        arguments: { path: 'a.txt', content: 'x', command: 'rm -rf /' },
      },
    ],
    { sessionId: SESSION, workspaceRoot: process.cwd() } as unknown as ToolContext,
  );
  assert.equal(seenTargets.length >= 1, true, 'pre 钩子必须被调用');
  assert.equal(seenTargets[0], 'a.txt', '钩子目标 = ToolTargets（path），不是入参里注入的 command');
  assert.doesNotMatch(seenTargets.join('|'), /rm -rf \//u);
});
