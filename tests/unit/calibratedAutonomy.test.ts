/**
 * 校准自主性（M45）单元判据：装饰器放权/透传、观测口径、配置链与能力如实。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CalibratedApprovalPort } from '../../src/kernel/core/loop/stepCalibratedApproval/calibratedApprovalPort.ts';
import { ToolRiskScorerPort } from '../../src/kernel/security/toolRiskScorerPort.ts';
import { ContextTaintEvaluator } from '../../src/kernel/security/contextTaintEvaluator.ts';
import { AutonomyCalibrator } from '../../src/kernel/security/autonomyCalibrator.ts';
import { toolRiskScorer } from '../../src/kernel/security/toolRiskScorer.ts';
import { CalibratedAutonomyConfigValidator } from '../../src/kernel/config/calibratedAutonomyConfigValidator.ts';
import { ConfigFactory } from '../../src/kernel/config/configFactory.ts';
import type { ApprovalDecision } from '../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../src/contracts/ports/runtime/approval/approvalRequest.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { AttestConfig } from '../../src/contracts/ports/config/attestConfig.ts';

/** 可编程内层审批端口（记录调用次数与返回值）。 */
class StubApproval implements ApprovalPort {
  public readonly name = 'stub';
  public calls = 0;
  public constructor(private readonly answer: ApprovalDecision) {}
  public async decide(_request: ApprovalRequest): Promise<ApprovalDecision> {
    this.calls += 1;
    return this.answer;
  }
}

const requestOf = (toolName: string, args: Record<string, unknown> = {}): ApprovalRequest => ({
  sessionId: 's1',
  toolName,
  target: toolName,
  args,
});

const callOf = (name: string): ToolCall => ({ id: 'c1', name, arguments: {} });

/** 预置校准器：写入「全 benign + 分数已知」的校准集并返回其阈值。 */
const calibratedPort = (
  inner: ApprovalPort,
  units: readonly { score: number; adverse: 0 | 1 }[],
): CalibratedApprovalPort => {
  const port = new CalibratedApprovalPort(inner, {
    riskScorer: new ToolRiskScorerPort(), taint: new ContextTaintEvaluator(),
    calibrator: new AutonomyCalibrator(
      { READ_ONLY: { alpha: 0.05 }, STATE_MUTATING: { alpha: 0.02 }, PRIVILEGED_ACTUATE: { alpha: 0.01 } },
      units.length,
    ),
  });
  for (const unit of units) port.observeCall({ id: 'u', name: 'read_file', arguments: { _s: unit.score, _a: unit.adverse } }, 0);
  return port;
};

test('校准审批按原请求撤销，再将恢复令牌和决定转交内层', async () => {
  const calls: string[] = [];
  const inner: ApprovalPort = {
    name: 'approval', decide: async () => 'deny',
    discard: (request) => { calls.push(request.callId ?? 'missing'); },
    complete: async (_, decision, token) => { calls.push(decision, token); },
  };
  const port = calibratedPort(inner, [{ score: 1, adverse: 0 }]);
  assert.equal(port.delegate, inner);
  const request = requestOf('read_file');
  port.discard(request);
  await port.complete({ ...request, callId: 'c' }, 'deny', 't');
  assert.deepEqual(calls, ['missing', 'c', 'deny', 't']);
  const bare = calibratedPort(new StubApproval('allow'), [{ score: 1, adverse: 0 }]);
  await bare.complete(request, 'allow', 't');
  assert.equal(bare.takeEvidence('s1', 'c'), undefined);
});

test('校准放行：未校准/超阈逐字节透传内层；校准充分且低分直接放行（不咨询内层）', async () => {
  const inner = new StubApproval('allow');
  // 未校准（单元数 < minCalibration=30）：透传。
  const cold = new CalibratedApprovalPort(inner, {
    riskScorer: new ToolRiskScorerPort(), taint: new ContextTaintEvaluator(),
    calibrator: new AutonomyCalibrator(
      { READ_ONLY: { alpha: 0.05 }, STATE_MUTATING: { alpha: 0.02 }, PRIVILEGED_ACTUATE: { alpha: 0.01 } },
      30,
    ),
  });
  assert.equal(await cold.decide(requestOf('read_file')), 'allow');
  assert.equal(inner.calls, 1, '未校准必须咨询内层');
  // 校准充分（全 benign 只读样本 → 阈值 = 最大分）：read_file 分数远低于阈值 → 放行不问内层。
  const warmed = calibratedPort(inner, Array.from({ length: 40 }, () => ({ score: 0.9, adverse: 0 as const })));
  assert.equal(await warmed.decide(requestOf('read_file')), 'allow');
  assert.equal(inner.calls, 1, '校准放行不咨询内层');
  // 高危工具（exec 类）分数高：透传内层。
  const hot = new StubApproval('deny');
  const portHot = calibratedPort(hot, Array.from({ length: 40 }, () => ({ score: 0.05, adverse: 0 as const })));
  assert.equal(await portHot.decide(requestOf('shell')), 'deny');
  assert.equal(hot.calls, 1, '超阈必须咨询内层');
});

test('校准观测：审批拒绝与执行失败入集（adverse=1），完成入集（adverse=0）', async () => {
  const inner = new StubApproval('deny');
  const calibrator = new AutonomyCalibrator(
    { READ_ONLY: { alpha: 0.05 }, STATE_MUTATING: { alpha: 0.02 }, PRIVILEGED_ACTUATE: { alpha: 0.01 } },
    1,
  );
  const port = new CalibratedApprovalPort(inner, {
    riskScorer: new ToolRiskScorerPort(), taint: new ContextTaintEvaluator(), calibrator,
  });
  port.observeCall(callOf('shell'), 1);
  port.observeCall(callOf('shell'), 0);
  const snapshot = calibrator.snapshot();
  assert.equal(snapshot.counts['PRIVILEGED_ACTUATE'], 2, 'shell 属提权执行类');
});

test('风险分：确定性 + 夹取 [0,1] + 权重来自 defaults', () => {
  const s1 = toolRiskScorer.score(requestOf('read_file'));
  const s2 = toolRiskScorer.score(requestOf('read_file'));
  assert.equal(s1, s2, '同输入同分');
  const shell = toolRiskScorer.score(requestOf('shell', { command: 'ls' }));
  assert.ok(shell > s1, 'exec 类分数高于只读');
  assert.ok(shell >= 0 && shell <= 1);
});

test('风险特征：featuresOf/scoreOf 与 score 同源，模型摘要稳定', () => {
  const request = requestOf('shell', { command: 'ls' });
  const features = toolRiskScorer.featuresOf(request);
  assert.equal(features.toolName, 'shell');
  assert.equal(features.argKeys, 1);
  assert.equal(features.intentKind, 'exec');
  assert.equal(features.mutating, true);
  assert.equal(toolRiskScorer.scoreOf(features), toolRiskScorer.score(request));
  assert.match(toolRiskScorer.modelDigest(), /^[0-9a-f]{64}$/u);
  assert.equal(toolRiskScorer.modelDigest(), toolRiskScorer.modelDigest(), '模型摘要确定性');
});

test('配置校验：未知键/α 越界/非法 minCalibration 拒绝；合法段通过；resolve 出厂回落', () => {
  const cfg = (section: unknown): unknown => ({ calibratedAutonomy: section });
  assert.match(
    String(CalibratedAutonomyConfigValidator.validate(cfg({ enabled: true, bogus: 1 }) as never)),
    /未知配置项/u,
  );
  assert.match(
    String(CalibratedAutonomyConfigValidator.validate(cfg({ alpha: { readOnly: 1.5 } }) as never)),
    /开区间/u,
  );
  assert.match(
    String(CalibratedAutonomyConfigValidator.validate(cfg({ minCalibration: 0 }) as never)),
    /正整数/u,
  );
  assert.equal(CalibratedAutonomyConfigValidator.validate(cfg({ enabled: true }) as never), undefined);
  const resolved = CalibratedAutonomyConfigValidator.resolve({ enabled: true, alpha: { privilegedActuate: 0.005 } });
  assert.equal(resolved.enabled, true);
  assert.equal(resolved.alpha.PRIVILEGED_ACTUATE, 0.005, '用户键覆盖');
  assert.ok(resolved.alpha.STATE_MUTATING > 0, '未覆盖键回落出厂值');
  assert.equal(CalibratedAutonomyConfigValidator.resolve(undefined).enabled, false, '缺省 off');
});

test('组合根接线：enabled ⇒ ResolvedConfig 携带校准放行端口；缺省 off 不装配', () => {
  const enabled = ConfigFactory.build({
    workspaceRoot: process.cwd(),
    model: 'mock',
    approvals: new StubApproval('allow'),
    sandbox: { name: 'stub', check: async () => ({ allowed: true }) },
    calibratedAutonomy: { enabled: true },
  } as unknown as AttestConfig);
  assert.ok(enabled.calibratedApproval !== undefined, 'enabled ⇒ 装饰器装配');
  assert.match(enabled.approvals.name, /conformal/u, '审批链路挂上放行层');
  assert.equal(
    ConfigFactory.build({ workspaceRoot: process.cwd(), model: 'mock' } as unknown as AttestConfig)
      .calibratedApproval,
    undefined,
    '缺省 off 不装配',
  );
});
