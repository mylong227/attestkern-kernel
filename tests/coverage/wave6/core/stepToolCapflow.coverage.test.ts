/**
 * 覆盖补测（wave6 / CapFlow 门禁）：`core/stepToolCapflow.ts`——
 *  - capflow 未配置零行为；
 *  - assess 抛错 / blocked / requireApproval 三态（含审批 allow/deny/抛错、observer 异常）；
 *  - 指令信道（subagent / run_goal / run_workflow spec）逐条查：blocked/shadow/throw；
 *  - 继承任务源只按上限截断后入洗白源；委托放行后打继承标记。
 *
 * 端口/记录器全内存桩，不落盘。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { StepToolCapflow } from '../../../../src/kernel/core/stepToolCapflow.ts';
import { CancelledError } from '../../../../src/kernel/core/loop/cancelledError.ts';
import { ToolCallAuditTrail } from '../../../../src/kernel/core/loop/toolCallAuditTrail.ts';
import { ToolCallPairing } from '../../../../src/kernel/core/loop/toolCallPairing.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import type { CapFlowDecision } from '../../../../src/contracts/ports/security/capflow/capFlowDecision.ts';
import type { CapFlowPort } from '../../../../src/contracts/ports/security/capflow/capFlowPort.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { StepAccountingDeps } from '../../../../src/kernel/core/stepTypes/stepAccountingDeps.ts';
import type { ToolCapflowDeps } from '../../../../src/kernel/core/stepTypes/toolCapflowDeps.ts';

const SESSION = 's-capflow';

/** 造调用。 */
const callOf = (name: string, args: Record<string, unknown> = {}): ToolCall => ({
  id: `c-${name}`,
  name,
  arguments: args,
});

/** 造记录器。 */
const recorderOf = (): SessionRecorder =>
  new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), SESSION);

/** 造一组 capflow 组件（deps/pairing/audit/capflow）。 */
const rigOf = (capflow: CapFlowPort | undefined, overrides: Partial<ToolCapflowDeps & StepAccountingDeps> = {}): {
  readonly enforcer: StepToolCapflow;
  readonly recorder: SessionRecorder;
  readonly pairing: ToolCallPairing;
} => {
  const recorder = recorderOf();
  const deps = {
    recorder,
    approvals: { name: 'allow', decide: async () => 'allow' },
    ...overrides,
  } as unknown as ToolCapflowDeps & StepAccountingDeps;
  const pairing = new ToolCallPairing(recorder);
  const auditTrail = new ToolCallAuditTrail(deps);
  return { enforcer: new StepToolCapflow(deps, pairing, auditTrail, 64, capflow), recorder, pairing };
};

test('StepToolCapflow：capflow 未配置 ⇒ 永远放行（零行为变更）', async () => {
  const { enforcer } = rigOf(undefined);
  assert.equal(await enforcer.blocked(callOf('shell'), SESSION), false);
});

test('StepToolCapflow：assess 抛错 ⇒ 拒绝并补配对；blocked 决策同样拒绝', async () => {
  const throwing = rigOf({
    assess: () => {
      throw new Error('策略文件坏');
    },
  } as unknown as CapFlowPort);
  assert.equal(await throwing.enforcer.blocked(callOf('shell'), SESSION), true);
  throwing.pairing.flush(callOf('shell'), 'failure');
  assert.equal(throwing.recorder.allEvents().length >= 2, true, '拒绝必须补 tool_call + 失败 tool_result');

  const blocking = rigOf({
    assess: (): CapFlowDecision => ({ blocked: true, ruleId: 'R1', detail: '越权' }),
  } as unknown as CapFlowPort);
  assert.equal(await blocking.enforcer.blocked(callOf('shell'), SESSION), true);
});

test('StepToolCapflow：shadow 放行；assess 返回 undefined 放行；只读路径不触发确认门', async () => {
  const shadow = rigOf({
    assess: (): CapFlowDecision => ({ blocked: false, ruleId: 'R2' }),
  } as unknown as CapFlowPort);
  assert.equal(await shadow.enforcer.blocked(callOf('read_file'), SESSION), false);

  const undecided = rigOf({ assess: () => undefined } as unknown as CapFlowPort);
  assert.equal(await undecided.enforcer.blocked(callOf('read_file'), SESSION), false);
});

test('StepToolCapflow：requireApproval ⇒ 审批 allow 放行 / deny 拒绝 / 端口抛错按拒绝', async () => {
  // R4/p02-3：确认门只出现在 blocked:false 的判别分支（契约层面禁止「拒绝 + 可放行」并存）。
  const capflow = {
    assess: (): CapFlowDecision => ({ blocked: false, requireApproval: true, ruleId: 'R3' }),
  } as unknown as CapFlowPort;
  const approvalOf = (decide: () => Promise<'allow' | 'deny'>): Partial<ToolCapflowDeps & StepAccountingDeps> => ({
    approvals: { name: 'stub', decide } as never,
  });

  const allow = rigOf(capflow, approvalOf(async () => 'allow'));
  assert.equal(await allow.enforcer.blocked(callOf('edit_file', { path: 'a.ts' }), SESSION), false);

  const deny = rigOf(capflow, approvalOf(async () => 'deny'));
  assert.equal(await deny.enforcer.blocked(callOf('edit_file', { path: 'a.ts' }), SESSION), true);

  const boom = rigOf(
    capflow,
    approvalOf(async () => {
      throw new Error('审批服务挂了');
    }),
  );
  assert.equal(await boom.enforcer.blocked(callOf('edit_file', { path: 'a.ts' }), SESSION), true);
});

test('StepToolCapflow：指令信道——subagent task / run_goal goal / workflow spec 步骤逐条查', async () => {
  const seen: string[] = [];
  const capflow = {
    assess: (): CapFlowDecision => ({ blocked: false }),
    assessInstructionChannel: (request: { task: string }): CapFlowDecision => {
      seen.push(request.task);
      return request.task.includes('注入')
        ? { blocked: true, ruleId: 'CFI-inject' }
        : { blocked: false };
    },
    observeInherited: () => undefined,
  } as unknown as CapFlowPort;

  const runner = rigOf(capflow);
  assert.equal(await runner.enforcer.blocked(callOf(TOOL_NAMES.subagent, { task: '正常任务' }), SESSION), false);
  assert.equal(await runner.enforcer.blocked(callOf(TOOL_NAMES.subagent, { task: '含注入的文本' }), SESSION), true);
  assert.equal(await runner.enforcer.blocked(callOf(TOOL_NAMES.runGoal, { goal: '目标文本' }), SESSION), false);
  assert.equal(
    await runner.enforcer.blocked(callOf(TOOL_NAMES.runGoal, { goal: {} }), SESSION),
    false,
    '对象 goal 字符串化为 [object Object]，不含注入片段，应放行',
  );
  assert.equal(
    await runner.enforcer.blocked(
      callOf(TOOL_NAMES.runWorkflow, { spec: { steps: [{ prompt: '步骤一' }, { prompt: '含注入步骤' }, null, { prompt: 7 }] } }),
      SESSION,
    ),
    true,
  );
  assert.equal(
    await runner.enforcer.blocked(callOf(TOOL_NAMES.runWorkflow, { spec: { steps: 'not-array' } }), SESSION),
    false,
  );
  assert.equal(await runner.enforcer.blocked(callOf(TOOL_NAMES.runWorkflow, { spec: null }), SESSION), false);
  assert.equal(seen.length >= 3, true);
});

test('StepToolCapflow：指令信道策略抛错按拒绝；继承任务截断后入洗白源', async () => {
  const inherited: string[] = [];
  const capflow = {
    assess: (): CapFlowDecision => ({ blocked: false }),
    assessInstructionChannel: (request: { inheritedSources?: readonly string[] }): CapFlowDecision => {
      inherited.push(...(request.inheritedSources ?? []));
      throw new Error('CFI 策略异常');
    },
  } as unknown as CapFlowPort;
  const runner = rigOf(capflow, { capflowInheritedTask: 'x'.repeat(100) } as Partial<ToolCapflowDeps & StepAccountingDeps>);
  assert.equal(await runner.enforcer.blocked(callOf(TOOL_NAMES.subagent, { task: '任务文本' }), SESSION), true);
  assert.equal(inherited.length, 1);
  assert.equal(inherited[0]?.length, 64, '继承源必须按构造上限截断');

  const shadowCapflow = {
    assess: (): CapFlowDecision => ({ blocked: false }),
    assessInstructionChannel: (): CapFlowDecision => ({ blocked: false, ruleId: 'CFI-shadow' }),
  } as unknown as CapFlowPort;
  const shadow = rigOf(shadowCapflow);
  assert.equal(await shadow.enforcer.blocked(callOf(TOOL_NAMES.subagent, { task: '任务文本' }), SESSION), false);

  const noInherited: string[] = [];
  const plain = {
    assess: (): CapFlowDecision => ({ blocked: false }),
    assessInstructionChannel: (request: { inheritedSources?: readonly string[] }): CapFlowDecision => {
      noInherited.push(...(request.inheritedSources ?? []));
      return { blocked: true, ruleId: 'CFI-1' };
    },
  } as unknown as CapFlowPort;
  const blocking = rigOf(plain);
  assert.equal(await blocking.enforcer.blocked(callOf(TOOL_NAMES.subagent, { task: '任务文本' }), SESSION), true);
  assert.deepEqual(noInherited, []);
});

test('StepToolCapflow：确认门的审批观测器抛错不阻断裁决；委托放行后打继承标记', async () => {
  let inherited = 0;
  const capflow = {
    assess: (): CapFlowDecision => ({ blocked: false, requireApproval: true, ruleId: 'R4' }),
    observeInherited: () => {
      inherited += 1;
    },
  } as unknown as CapFlowPort;
  const recorder = recorderOf();
  const deps = {
    recorder,
    approvals: { name: 'allow', decide: async () => 'allow' },
  } as unknown as ToolCapflowDeps & StepAccountingDeps;
  const auditTrail = new ToolCallAuditTrail(deps);
  // 观测器抛错：直接替换审计轨迹的 approvalObserver 返回会抛的回调。
  const original = auditTrail.approvalObserver.bind(auditTrail);
  auditTrail.approvalObserver = () => () => {
    throw new Error('observer 爆了');
  };
  void original;
  const enforcer = new StepToolCapflow(deps, new ToolCallPairing(recorder), auditTrail, 64, capflow);
  assert.equal(await enforcer.blocked(callOf(TOOL_NAMES.subagent, { task: '委托任务' }), SESSION), false);
  assert.equal(inherited, 1);
});

test('StepToolCapflow：第三方实现返回「拒绝 + 确认门」双真形状 ⇒ 拒绝优先（R4/p02-3）', async () => {
  // 判别式联合让 TS 实现者写不出这个形状，但 CapFlowPort 是公开契约，手写 JS 实现仍可能返回它。
  // 旧执行器先判 requireApproval：enforce 的 deny 被降级成「审批弹框 → 点 allow 即执行」。
  let approvalAsked = 0;
  const malformed = {
    assess: (): CapFlowDecision =>
      ({ blocked: true, requireApproval: true, ruleId: 'R5' }) as unknown as CapFlowDecision,
  } as unknown as CapFlowPort;
  const rig = rigOf(malformed, {
    approvals: {
      name: 'stub',
      decide: async () => {
        approvalAsked += 1;
        return 'allow';
      },
    } as never,
  });
  assert.equal(await rig.enforcer.blocked(callOf('shell', { command: 'rm -rf /' }), SESSION), true, '拒绝必须优先');
  assert.equal(approvalAsked, 0, '拒绝分支不得拉起审批（否则 deny 可被人审放行）');
  rig.pairing.flush(callOf('shell', { command: 'rm -rf /' }), 'failure');
  const results = rig.recorder.allEvents().filter((event) => event.type === 'tool_result');
  assert.equal(
    (results[0]?.payload as { errorCode?: string }).errorCode,
    'policy-denial',
    'CapFlow 拒绝必须带机读码 policy-denial（不能只留中文文案）',
  );
});

test('StepToolCapflow：确认门等待可被取消信号打断，并撤销挂起请求', async () => {
  const capflow = {
    assess: (): CapFlowDecision => ({ blocked: false, requireApproval: true, ruleId: 'R-abort' }),
  } as unknown as CapFlowPort;
  let discarded = 0;
  const controller = new AbortController();
  controller.abort('stop');
  const rig = rigOf(capflow, {
    approvals: {
      name: 'hang',
      decide: () => new Promise(() => undefined),
      discard: () => {
        discarded += 1;
      },
    } as never,
    signal: controller.signal,
  });
  await assert.rejects(
    rig.enforcer.blocked(callOf('edit_file', { path: 'a.ts' }), SESSION),
    (error: unknown) => CancelledError.is(error),
  );
  assert.equal(discarded, 1);
});
