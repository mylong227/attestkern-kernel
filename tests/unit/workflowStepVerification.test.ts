/**
 * 工作流步骤必须携带验证状态（2026-11-08 审计 P2 回归）。
 *
 * 旧实现 `WorkflowStepResults.done` 硬编码 `ok:true, status:'done'` 并**丢掉**
 * `AgentResult.verificationState`。子代理带着 `failed`（完成闸门/VRR-Stop 判定未通过）或
 * `unverified`（闸门已用过、二次宣告无法再核验）收尾时，它的文本被原样注入下游 prompt，
 * 下游把「未验证/验证失败」读成「前序已确认的事实」，假完成沿 DAG 传染。
 *
 * 修复：结果对象透传 `verificationState`，注入值统一经 `blackboardValueOf` 加未完成前缀。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { WorkflowStepResults } from '../../src/kernel/autonomy/workflowStepResults.ts';
import type { AgentResult } from '../../src/contracts/ports/runtime/agent/agentResult.ts';
import type { WorkflowStep } from '../../src/contracts/ports/autonomy/workflowStep.ts';

const step: WorkflowStep = { id: 'step-a', prompt: '产出结论' };

test('回放即使标记 done 也不能复用截断、中止或验证失败的步骤', () => {
  const replay: Parameters<typeof WorkflowStepResults.reused>[0] = {
    header: { t: 'run.start', runId: 'r', specHash: 'h', maxConcurrency: 1, at: '2026-01-01', spec: { steps: [step] } },
    statuses: new Map([[step.id, 'done']]), outputs: new Map(), attempts: new Map(),
    interrupted: new Set(), truncated: new Set(), aborted: new Set(), verification: new Map(), ended: true,
  };
  for (const key of ['truncated', 'aborted']) {
    assert.equal(WorkflowStepResults.reused({ ...replay, [key]: new Set([step.id]) }, step.id), undefined);
  }
  assert.equal(WorkflowStepResults.reused({ ...replay, verification: new Map([[step.id, 'failed']]) }, step.id), undefined);
  const reused = WorkflowStepResults.reused({ ...replay, verification: new Map([[step.id, 'not-run']]) }, step.id);
  assert.equal(reused?.verificationState, 'not-run');
  assert.equal(reused?.output, undefined);
});

/** 构造子代理结果（只填断言需要的字段）。 */
const outcomeOf = (
  verificationState: AgentResult['verificationState'],
): AgentResult => ({
  sessionId: 'sess-wf', persisted: true,
  finalText: '前序步骤的产出文本',
  steps: 2,
  events: [],
  ...(verificationState === undefined ? {} : { verificationState }),
});

test('verificationState=failed：新结果阻断下游，旧 done 输出保留「验证失败」前缀', () => {
  const result = WorkflowStepResults.done(step, outcomeOf('failed'), Date.now());

  assert.equal(result.verificationState, 'failed', '验证状态不得被硬编码 done 丢掉');
  assert.equal(result.status, 'failed');
  assert.equal(result.ok, false);
  assert.equal(WorkflowStepResults.blackboardValueOf(result), undefined);
  const injected = WorkflowStepResults.blackboardValueOf({ ...result, status: 'done' });
  assert.ok(injected !== undefined, 'done 且无截断的步骤仍应注入下游');
  assert.match(injected, /【前序步骤验证失败/u, '下游注入必须带未通过核验标注');
  assert.match(injected, /前序步骤的产出文本/u, '标注不得吞掉正文');
});

test('verificationState=unverified：注入值带「未验证」前缀（不得读成验证通过）', () => {
  const result = WorkflowStepResults.done(step, outcomeOf('unverified'), Date.now());

  assert.equal(result.verificationState, 'unverified');
  const injected = WorkflowStepResults.blackboardValueOf(result);
  assert.match(String(injected), /【前序步骤未验证/u);
});

test('verificationState=not-run 与未上报：不额外标注（既有行为不变）', () => {
  for (const state of ['not-run', undefined] as const) {
    const result = WorkflowStepResults.done(step, outcomeOf(state), Date.now());
    const injected = WorkflowStepResults.blackboardValueOf(result);
    assert.equal(
      injected,
      '前序步骤的产出文本',
      `状态 ${String(state)} 不应产生未完成前缀（未上报 != 未验证）`,
    );
  }
});

test('failed 步骤不注入下游（fail-closed 传播优先于前缀标注）', () => {
  const failed = WorkflowStepResults.failed(step, '子代理崩溃', Date.now());
  assert.equal(WorkflowStepResults.blackboardValueOf(failed), undefined);
});

test('usageTokens：步骤结果透传子代理用量（工作流聚合派生成本）', () => {
  const withUsage: AgentResult = { ...outcomeOf(undefined), usageTokens: 1234 };
  const result = WorkflowStepResults.done(step, withUsage, Date.now());
  assert.equal(result.usageTokens, 1234);
  const without = WorkflowStepResults.done(step, outcomeOf(undefined), Date.now());
  assert.equal(without.usageTokens, undefined);
});
