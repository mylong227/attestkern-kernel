/**
 * 覆盖补测（同目录其余 unc>5 文件 · 第二批 · evolution）：
 *  - `src/kernel/evolution/failClosedEvolutionGate.ts`（门禁默认拒绝 / 安全拦截 / 基线候选 / 审计）
 *  - `src/kernel/evolution/rlvrLoop.ts`（失败回填 prompt 的有界口径、异常奖励、阈值与 best）
 *  - `src/kernel/evolution/twistDiscoveryEngine.ts`（数组/函数源、预算、配对去重、桶键）
 *  - `src/kernel/evolution/archiveCurator.ts`（入档 → 复活 → 冻结、复核超限退役）
 *  - `src/kernel/evolution/rlvrController/rlvrEvolutionController.ts`（覆盖率闸 + 体检报告）
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { FailClosedEvolutionGate } from '../../../../src/kernel/evolution/failClosedEvolutionGate.ts';
import { RlvrLoop } from '../../../../src/kernel/evolution/rlvrLoop.ts';
import { InMemoryReplayBuffer } from '../../../../src/kernel/evolution/inMemoryReplayBuffer.ts';
import { TwistDiscoveryEngine } from '../../../../src/kernel/evolution/twistDiscoveryEngine.ts';
import { ArchiveCurator } from '../../../../src/kernel/evolution/archiveCurator.ts';
import { EliteReentryDiscovery } from '../../../../src/kernel/evolution/eliteReentryDiscovery.ts';
import { RlvrEvolutionController } from '../../../../src/kernel/evolution/rlvrController/rlvrEvolutionController.ts';
import { PromotionAdmission } from '../../../../src/kernel/evolution/promotionAdmission.ts';
import type {
  Candidate,
  EvolutionContext,
  EvolutionController,
  PromotionVerdict,
} from '../../../../src/contracts/ports/runtime/evolution.ts';
import type { ArchivedCandidate } from '../../../../src/contracts/ports/runtime/evolution/candidateArchive/archivedCandidate.ts';
import type { Skill } from '../../../../src/contracts/ports/skill/skill.ts';
import type { CodeCandidate } from '../../../../src/contracts/ports/runtime/evolution/codeCandidate.ts';
import type { CoverageMeter } from '../../../../src/kernel/evolution/rewardCoverageMeter.ts';
import type { CoverageSnapshot } from '../../../../src/kernel/evolution/rewardCoverageMeter/coverageSnapshot.ts';
import type { DiscoveryEngine } from '../../../../src/contracts/ports/runtime/evolution.ts';

/** 造技能。 */
const skillOf = (name: string): Skill => ({
  name,
  description: `desc-${name}`,
  instructions: `ins-${name}`,
});

/** 造候选。 */
const candidateOf = (name: string, source = `twist:${name}`): Candidate => ({
  skill: skillOf(name),
  source,
});

/** 造裁决。 */
const verdictOf = (
  name: string,
  promoted: boolean,
  score = 0.5,
  source = `twist:${name}`,
): PromotionVerdict => ({
  candidate: candidateOf(name, source),
  promoted,
  score,
  baselineScore: 0,
  safety: 'pass',
  reason: promoted ? '达标晋升' : '未达阈值',
});

test('FailClosedEvolutionGate：无基准时默认拒绝（fail-closed）', async () => {
  const gate = new FailClosedEvolutionGate();
  const verdict = await gate.evaluate(candidateOf('a'));
  assert.equal(verdict.promoted, false, '缺省基准恒 0，永远达不到 minGain');
  assert.equal(verdict.score, 0);
  assert.equal(verdict.safety, 'pass');
});

test('FailClosedEvolutionGate：安全拦截优先于基准，score 记 0', async () => {
  const gate = new FailClosedEvolutionGate({
    benchmark: async () => 1,
    safety: () => false,
  });
  const verdict = await gate.evaluate(candidateOf('a'));
  assert.equal(verdict.promoted, false);
  assert.equal(verdict.safety, 'blocked');
  assert.equal(verdict.score, 0);
  assert.match(verdict.reason, /安全检查未过/u);
});

test('FailClosedEvolutionGate：基线候选经基准取分，审计写入 detail', async () => {
  const audited: unknown[] = [];
  const gate = new FailClosedEvolutionGate({
    benchmark: async (candidate) => (candidate.source === 'baseline' ? 0.8 : 0.9),
    baseline: candidateOf('base', 'baseline'),
    minGain: 0.05,
    sessionId: 'sess-evolution',
    audit: {
      record: (event: unknown) => {
        audited.push(event);
      },
    } as never,
  });
  const verdict = await gate.evaluate(candidateOf('challenger'));
  assert.equal(verdict.baselineScore, 0.8);
  assert.equal(verdict.score, 0.9);
  assert.equal(verdict.promoted, true);
  assert.equal(audited.length, 1);
  const event = audited[0] as { type: string; sessionId: string; detail: { promoted: boolean } };
  assert.equal(event.type, 'evolution');
  assert.equal(event.sessionId, 'sess-evolution');
  assert.equal(event.detail.promoted, true);
});

test('rlvrLoop.composePrompt：空原因原文透传；最近 5 条、单条 ≤200 字', () => {
  assert.equal(RlvrLoop.composePrompt('原始 prompt'), '原始 prompt');
  assert.equal(RlvrLoop.composePrompt('原始 prompt', []), '原始 prompt');
  assert.equal(RlvrLoop.composePrompt('原始 prompt', ['  ', '\t']), '原始 prompt');

  const reasons = Array.from({ length: 7 }, (_unused, index) => `原因-${String(index)}`);
  const composed = RlvrLoop.composePrompt('prompt', reasons);
  assert.match(composed, /【历史失败原因（回填，避免重犯）】/u);
  assert.ok(composed.includes('原因-2'), '只保留最近 5 条');
  assert.ok(!composed.includes('原因-1'));
  assert.ok(!composed.includes('原因-6\n'));

  const long = 'x'.repeat(300);
  const truncated = RlvrLoop.composePrompt('p', [long]);
  assert.ok(truncated.includes(`${'x'.repeat(200)}…`), '超长原因截断到 200 字并加省略号');
});

test('rlvrLoop.run：采样提前结束 / 奖励抛错按 0 / minReward 阈值 / best 取最高', async () => {
  const buffer = new InMemoryReplayBuffer();
  const sampler = {
    sample: (_prompt: string, index: number): CodeCandidate | undefined =>
      index < 3 ? { id: `c${String(index)}`, code: `code-${String(index)}` } : undefined,
  };
  const loop = new RlvrLoop({
    sampler,
    buffer,
    samplesPerPrompt: 8,
    minReward: 0.5,
    reward: async (candidate) => {
      if (candidate.id === 'c0') throw new Error('验证器崩溃');
      return candidate.id === 'c1' ? 0.9 : 0.4;
    },
  });
  const result = await loop.run('任务', { failureReasons: ['上次失败'] });
  assert.equal(result.kept, 1, '只有 c1 达阈值');
  assert.equal(result.best?.candidate.id, 'c1');
  assert.equal(result.bufferSize, 1);
});

test('TwistDiscoveryEngine：数组源按配对生成、跨轮去重、预算与桶键', () => {
  const compose = (a: Skill, b: Skill): Skill => ({
    ...skillOf(`${a.name}+${b.name}`),
    moire: { turn: 0.5 } as never,
  });
  const skills = [skillOf('a'), skillOf('b'), skillOf('c')];
  const engine = new TwistDiscoveryEngine({ skills, compose, maxCandidates: 2 });
  const first = engine.nextCandidates();
  assert.equal(first.length, 2);
  assert.equal(first[0]?.source, 'twist:a+b');
  assert.ok(first[0]?.meta !== undefined);
  assert.deepEqual(engine.budgetUsed(), { generated: 2, maxCandidates: 2 });
  assert.deepEqual(engine.nextCandidates(), [], '预算耗尽返回空批');

  const generous = new TwistDiscoveryEngine({ skills, compose, maxCandidates: 10, fieldSize: 4 });
  const round1 = generous.nextCandidates();
  assert.equal(round1.length, 3, '3 个技能两两组合');
  assert.deepEqual(generous.nextCandidates(), [], '配对已消费完');

  const context: EvolutionContext = {
    bucketKey: 'ci',
    budget: { generated: 0, maxCandidates: 10 },
  } as unknown as EvolutionContext;
  const bucketEngaged = new TwistDiscoveryEngine({ skills, compose, maxCandidates: 10 });
  const bucketed = bucketEngaged.propose(context);
  assert.equal(bucketed[0]?.source, 'twist:ci:a+b');

  const exhausted: EvolutionContext = {
    budget: { generated: 10, maxCandidates: 10 },
  } as unknown as EvolutionContext;
  assert.deepEqual(new TwistDiscoveryEngine({ skills, compose, maxCandidates: 10 }).propose(exhausted), []);

  const functionSource = new TwistDiscoveryEngine({
    skills: () => skills,
    compose,
    maxCandidates: 1,
  });
  assert.equal(functionSource.nextCandidates().length, 1);
});

/** 档案端口替身。 */
class ArchiveStub {
  public readonly frozen: { name: string; reason: string }[] = [];
  public readonly puts: { name: string; bucket: string; score: number }[] = [];
  public revived: readonly ArchivedCandidate[] = [];
  public put(candidate: Candidate, bucketKey: string, score: number): void {
    this.puts.push({ name: candidate.skill.name, bucket: bucketKey, score });
  }
  public elites(): readonly ArchivedCandidate[] {
    return [];
  }
  public freeze(key: string, reason: string): boolean {
    this.frozen.push({ name: key, reason });
    return true;
  }
  public reviveFor(): readonly ArchivedCandidate[] {
    return this.revived;
  }
}

/** 造重入条目。 */
const archivedOf = (name: string): ArchivedCandidate => ({
  candidate: candidateOf(name),
  bucketKey: 'twist',
  score: 0.3,
  seq: 1,
});

test('ArchiveCurator：入档 → 复活 → 冻结三段纪律与复核超限退役', () => {
  const archive = new ArchiveStub();
  const inner: DiscoveryEngine = {
    nextCandidates: () => [],
    budgetUsed: () => ({ generated: 0, maxCandidates: 10 }),
  };
  const reentry = new EliteReentryDiscovery({ inner, maxReentryPerCycle: 2 });
  const curator = new ArchiveCurator({
    archive,
    reentry,
    maxRecheckAttempts: 1,
  });
  assert.equal(curator.pending(), 0);

  archive.revived = [archivedOf('old')];
  const first = curator.update([verdictOf('a', true, 0.9), verdictOf('b', false, 0.3)]);
  assert.equal(first.archived, 2);
  assert.equal(first.revived, 1, '早前冻结者复活并排入重入');
  assert.deepEqual(
    archive.puts.map((entry) => entry.bucket),
    ['twist', 'twist'],
  );
  assert.deepEqual(
    archive.frozen.map((entry) => entry.reason),
    ['promoted', 'rejected:0.300'],
  );
  assert.equal(curator.pending(), 1, '重入队列收到复活者');

  const second = curator.update([verdictOf('a', true, 0.9)]);
  assert.equal(second.revived, 0, '复核次数已达上限 ⇒ 退役停复活');
  assert.ok(
    archive.frozen.some((entry) => entry.reason === 'rejected:rechecks-exhausted'),
    '退役申报如实写进 reason',
  );
});

test('ArchiveCurator：无重入通道时 pending 恒 0；自定义桶键生效', () => {
  const archive = new ArchiveStub();
  const curator = new ArchiveCurator({
    archive,
    bucketFor: (candidate) => candidate.source.split(':').at(-1) ?? 'unknown',
  });
  curator.update([verdictOf('x', false, 0.1, 'twist:custom:x')]);
  assert.equal(archive.puts[0]?.bucket, 'x');
  assert.equal(curator.pending(), 0);
});

/** 覆盖率计量器替身。 */
const meterOf = (coverage: number, note = '覆盖不足'): CoverageMeter => {
  const snapshot: CoverageSnapshot = { samples: 1, verified: 1 };
  return {
    wrap: () => async () => 1,
    report: () => ({ coverage, honestNote: note }),
    snapshot: () => snapshot,
    reportDelta: () => ({ coverage, honestNote: note }),
  };
};

/** 内层控制器替身。 */
const innerControllerOf = (verdicts: readonly PromotionVerdict[]): EvolutionController =>
  ({
    autoRun: true,
    evaluate: async (candidate: Candidate) => verdicts[0] ?? verdictOf(candidate.skill.name, false),
    cycle: async () => verdicts,
    budgetUsed: () => ({ generated: 0, maxCandidates: 5 }),
  }) as unknown as EvolutionController;

test('RlvrEvolutionController：覆盖率达标 ⇒ 晋升回调触发并出体检报告', async () => {
  const promoted: string[] = [];
  const controller = new RlvrEvolutionController({
    inner: innerControllerOf([verdictOf('a', true, 0.9)]),
    admission: new PromotionAdmission(),
    meter: meterOf(0.9, '实测覆盖 90%'),
    minCoverage: 0.5,
    onPromote: (candidate) => {
      promoted.push(candidate.skill.name);
    },
  });
  assert.equal(controller.autoRun, true);
  assert.equal(controller.report(), undefined);
  const final = await controller.cycle();
  assert.equal(final[0]?.promoted, true);
  assert.deepEqual(promoted, ['a']);
  const report = controller.report();
  assert.equal(report?.coverage, 0.9);
  assert.equal(report?.promoted, 1);
  assert.equal(report?.rejected, 0);
  assert.equal(report?.honestNote, '实测覆盖 90%');
  assert.equal((await controller.evaluate(candidateOf('x'))).promoted, true, 'evaluate 直接转发内层裁决');
  assert.deepEqual(controller.budgetUsed(), { generated: 0, maxCandidates: 5 });
});

test('RlvrEvolutionController：覆盖率低于下限 ⇒ 整轮不晋升（理由注明闸位）', async () => {
  const promoted: string[] = [];
  const controller = new RlvrEvolutionController({
    inner: innerControllerOf([verdictOf('a', true, 0.9), verdictOf('b', false, 0.1)]),
    admission: new PromotionAdmission(),
    meter: meterOf(0.1, '样本不足'),
    minCoverage: 0.5,
    onPromote: (candidate) => {
      promoted.push(candidate.skill.name);
    },
  });
  const final = await controller.cycle();
  assert.equal(final[0]?.promoted, false);
  assert.match(final[0]?.reason ?? '', /覆盖率闸否决晋升：样本不足/u);
  assert.equal(final[1]?.promoted, false, '未晋升者原样保留');
  assert.deepEqual(promoted, []);
  assert.equal(controller.report()?.promoted, 0);
  assert.equal(controller.report()?.rejected, 2);
});


