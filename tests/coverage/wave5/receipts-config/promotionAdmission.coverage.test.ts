/**
 * 覆盖补测：`src/kernel/evolution/promotionAdmission.ts`（晋升准入 = 多样性闸 + 退火接受）。
 *
 * 既有判据只走「门禁/RLVR 裁决流的正常晋升」，这里补的是**准入层只做减法**的每条边缘：
 *  - 空裁决流（无晋升者）与纯未通过裁决（三类失败归类：RLVR 红样本 / 安全拦截 / 未达阈值）；
 *  - 同一失败签名重复 3 次 ⇒ 挖掘器升格提案；失败域取 `source` 的算子前缀（有/无冒号）；
 *  - 多样性闸配额剔除（Echo 副本）与塌缩告警（去重率低于守卫阈值）；
 *  - 退火接受的高温放行 / 低温拒绝两条判定，及温度单调不升；
 *  - 同一技能引用出现多次时 `matchAdmitted` 按序消费；
 *  - 失败历史有界化（> MAX_FAILURES 只留最近 1000 条）。
 *
 * 每条用例都断言「未通过的裁决原样返回」——准入层绝不把未通过的候选改写成晋升。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PromotionAdmission } from '../../../../src/kernel/evolution/promotionAdmission.ts';
import { AnnealedAcceptance } from '../../../../src/kernel/evolution/annealedAcceptance.ts';
import { DiversityGuard } from '../../../../src/kernel/evolution/diversityGuard.ts';
import type { Candidate, PromotionVerdict } from '../../../../src/contracts/ports/runtime/evolution.ts';
import type { Skill } from '../../../../src/contracts/ports/skill/skill.ts';

/** 造技能（instructions 决定多样性指纹）。 */
const skillOf = (name: string, instructions = `ins-${name}`, tags: readonly string[] = []): Skill => ({
  name,
  description: `desc-${name}`,
  instructions,
  ...(tags.length === 0 ? {} : { tags }),
});

/** 造候选（来源决定失败域）。 */
const candidateOf = (name: string, source: string, instructions?: string): Candidate => ({
  skill: skillOf(name, instructions),
  source,
});

/** 造裁决。 */
const verdictOf = (
  candidate: Candidate,
  overrides: Partial<Pick<PromotionVerdict, 'promoted' | 'score' | 'safety' | 'reason'>> = {},
): PromotionVerdict => ({
  candidate,
  promoted: overrides.promoted ?? true,
  score: overrides.score ?? 0.5,
  baselineScore: 0,
  safety: overrides.safety ?? 'pass',
  reason: overrides.reason ?? '基准达标',
});

test('空裁决流：不晋升任何候选、不告警、不产出提案', () => {
  const admission = new PromotionAdmission();
  const result = admission.admit([]);
  assert.deepEqual(result.verdicts, []);
  assert.deepEqual(result.promoted, []);
  assert.deepEqual(result.rejections, []);
  assert.equal(result.collapsed, false);
  assert.equal(result.distinctRatio, 1);
  assert.deepEqual(result.proposals, []);
  assert.equal(admission.failureCount, 0);
  assert.equal(admission.temperature, 1);
});

test('未通过裁决：按 RLVR / 安全拦截 / 未达阈值三类归类，且原样返回', () => {
  const admission = new PromotionAdmission();
  const rlvr = verdictOf(candidateOf('a', 'twist:a+b'), {
    promoted: false,
    reason: 'RLVR 红样本',
  });
  const blocked = verdictOf(candidateOf('b', 'incumbent'), {
    promoted: false,
    safety: 'blocked',
    reason: '安全检查未过',
  });
  const below = verdictOf(candidateOf('c', 'moire'), {
    promoted: false,
    reason: '得分低于阈值',
  });
  const result = admission.admit([rlvr, blocked, below]);
  assert.deepEqual(result.verdicts, [rlvr, blocked, below], '未通过裁决不得被改写');
  assert.deepEqual(result.promoted, []);
  assert.deepEqual(result.rejections, []);
  assert.equal(result.collapsed, false);
  assert.equal(admission.failureCount, 3);
  assert.deepEqual(result.proposals, [], '三种签名各一次，均未达升格阈值');
});

test('同一失败签名重复 3 次 ⇒ 失败模式挖掘器升格提案（域取 source 前缀）', () => {
  const admission = new PromotionAdmission();
  const verdicts = [
    verdictOf(candidateOf('a', 'twist:a+b'), { promoted: false, reason: 'RLVR 红样本' }),
    verdictOf(candidateOf('b', 'twist:c+d'), { promoted: false, reason: 'RLVR 红样本' }),
    verdictOf(candidateOf('c', 'twist:e+f'), { promoted: false, reason: 'RLVR 红样本' }),
  ];
  const result = admission.admit(verdicts);
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0]?.signatureKey, 'eval:rlvr-red × twist');
  assert.equal(result.proposals[0]?.occurrences, 3);
  assert.match(result.proposals[0]?.summary ?? '', /防再犯/u);
});

test('多样性闸：同指纹第三份起拒；退火高温放行，裁决改写为未晋升', () => {
  const admission = new PromotionAdmission({
    acceptance: new AnnealedAcceptance({ initialTemperature: 1e9, cooling: 1 }),
  });
  const same = skillOf('echo', 'identical instructions', ['t']);
  const verdicts = [
    verdictOf({ skill: same, source: 'twist:a' }, { score: 0.9 }),
    verdictOf({ skill: same, source: 'twist:b' }, { score: 0.8 }),
    verdictOf({ skill: same, source: 'twist:c' }, { score: 0.7 }),
  ];
  const result = admission.admit(verdicts);
  assert.equal(result.verdicts[0]?.promoted, true);
  assert.equal(result.verdicts[1]?.promoted, true);
  assert.equal(result.verdicts[2]?.promoted, false, '第三份 Echo 副本必须被多样性闸拒');
  assert.match(result.verdicts[2]?.reason ?? '', /多样性闸否决晋升：指纹/u);
  assert.equal(result.rejections.length, 1);
  assert.equal(result.rejections[0]?.stage, 'diversity');
  assert.equal(result.rejections[0]?.candidate.source, 'twist:c');
  assert.deepEqual(
    result.promoted.map((candidate) => candidate.source),
    ['twist:a', 'twist:b'],
  );
  assert.equal(admission.failureCount, 1, '多样性闸剔除登记为失败记录');
  assert.equal(result.collapsed, false);
});

test('退火接受低温拒绝：略低分者被剔除，温度单调不升', () => {
  const admission = new PromotionAdmission({
    acceptance: new AnnealedAcceptance({ initialTemperature: 1e-6 }),
  });
  const verdicts = [
    verdictOf(candidateOf('a', 'twist:a'), { score: 0.9 }),
    verdictOf(candidateOf('b', 'twist:b'), { score: 0.8 }),
  ];
  const result = admission.admit(verdicts);
  assert.equal(result.verdicts[1]?.promoted, false);
  assert.match(result.verdicts[1]?.reason ?? '', /退火接受否决晋升：Δ=0\.100/u);
  assert.equal(result.rejections.length, 1);
  assert.equal(result.rejections[0]?.stage, 'annealing');
  assert.ok(admission.temperature < 1e-6, '温度必须随判定单调不升');
  assert.ok(admission.temperature > 0, '温度不得归零（有下限）');
  assert.equal(admission.failureCount, 1);
});

test('多样性塌缩：同引用同指纹两份准入 ⇒ 去重率 0.5 触发塌缩告警并登记失败', () => {
  const shared = skillOf('collapse');
  const admission = new PromotionAdmission({
    guard: new DiversityGuard({ maxDuplicates: 2, minDistinctRatio: 1 }),
    acceptance: new AnnealedAcceptance({ initialTemperature: 1e9 }),
  });
  const verdicts = [
    verdictOf({ skill: shared, source: 'twist:a' }, { score: 0.9 }),
    verdictOf({ skill: shared, source: 'twist:b' }, { score: 0.8 }),
  ];
  const result = admission.admit(verdicts);
  assert.equal(result.collapsed, true);
  assert.equal(result.distinctRatio, 0.5);
  assert.equal(admission.failureCount, 1, '塌缩本身登记一条失败记录');
  assert.deepEqual(
    result.promoted.map((candidate) => candidate.source),
    ['twist:a', 'twist:b'],
    '配额内两份都准入（同一技能引用按序消费）',
  );
});

test('混合裁决流：晋升者按分数降序扫描，未晋升者原样透传、原序保持', () => {
  const admission = new PromotionAdmission({
    acceptance: new AnnealedAcceptance({ initialTemperature: 1e-6 }),
  });
  const red = verdictOf(candidateOf('red', 'twist:r'), {
    promoted: false,
    reason: '门禁未达阈值',
  });
  const green = verdictOf(candidateOf('green', 'twist:g'), { score: 0.9 });
  const low = verdictOf(candidateOf('low', 'moire'), { score: 0.2 });
  const result = admission.admit([red, green, low]);
  assert.equal(result.verdicts.length, 3);
  assert.equal(result.verdicts[0], red, '非晋升裁决必须原对象返回');
  assert.equal(result.verdicts[1], green, '最高分者恒接受（无 incumbent）');
  assert.equal(result.verdicts[2]?.promoted, false, '低分者的退火接受被拒');
  assert.equal(admission.failureCount, 2, '一条门禁未过 + 一条退火拒绝');
});

test('失败历史有界化：超过 1000 条只保留最近 1000 条', () => {
  const admission = new PromotionAdmission();
  const verdicts = Array.from({ length: 1001 }, (_unused, index) =>
    verdictOf(candidateOf(`c${String(index)}`, 'twist:x'), {
      promoted: false,
      reason: 'RLVR 红样本',
    }),
  );
  const result = admission.admit(verdicts);
  assert.equal(admission.failureCount, 1000);
  assert.equal(result.proposals[0]?.occurrences, 1000, '提案按裁剪后的失败历史计数');
});

test('确定性：同种子同输入 ⇒ 同裁决序列（退火不掷硬币）', () => {
  const run = (): PromotionVerdict[] => {
    const admission = new PromotionAdmission({
      acceptance: new AnnealedAcceptance({ seed: 7, initialTemperature: 0.5 }),
    });
    return [
      ...admission.admit([
        verdictOf(candidateOf('a', 'twist:a'), { score: 0.9 }),
        verdictOf(candidateOf('b', 'twist:b'), { score: 0.85 }),
        verdictOf(candidateOf('c', 'twist:c'), { score: 0.1 }),
      ]).verdicts,
    ];
  };
  assert.deepEqual(run(), run());
});
