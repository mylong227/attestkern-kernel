/**
 * wave8 / cov-ab 清扫 · 进化长尾一批（全部注入桩，无第三方依赖）：
 *
 * - `RewardCoverageMeter` / `BucketedCoverageMeter`：reset 归零（下一轮体检起点）；
 * - `ArchiveCurator`：复核次数表到上限后按插入序淘汰最旧（内存有界）；
 * - `CascadeReward`：静态否决时观测抛错不得连累短路判定；
 * - `CommandRewardProbe`：缺省 spawn / spawn 抛错两条不可验证口径；
 * - `RlvrController`：无围栏时原文、生成异常伪样本、默认门禁打分器；
 * - `RlvrEvolutionController`：多样性塌缩告警与观测异常旁路。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import { ArchiveCurator } from '../../../../src/kernel/evolution/archiveCurator.ts';
import { BucketedCoverageMeter } from '../../../../src/kernel/evolution/bucketedCoverageMeter.ts';
import { CascadeReward } from '../../../../src/kernel/evolution/cascadeReward.ts';
import { RewardCoverageMeter } from '../../../../src/kernel/evolution/rewardCoverageMeter.ts';
import { CommandRewardProbe } from '../../../../src/kernel/evolution/rewardCoverageMeter/commandRewardProbe.ts';
import { RlvrController } from '../../../../src/kernel/evolution/rlvrController.ts';
import { RlvrEvolutionController } from '../../../../src/kernel/evolution/rlvrController/rlvrEvolutionController.ts';
import { log } from '../../../../src/kernel/util/logger.ts';
import type {
  Candidate,
  EvolutionController,
  PromotionVerdict,
} from '../../../../src/contracts/ports/runtime/evolution.ts';
import type { CoverageMeter, CoverageSnapshot } from '../../../../src/kernel/evolution/rewardCoverageMeter.ts';
import type { CoverageReportSurface } from '../../../../src/kernel/evolution/rewardCoverageMeter/coverageReportSurface.ts';
import type { CandidateArchivePort } from '../../../../src/contracts/ports/runtime/evolution/candidateArchive/candidateArchivePort.ts';
import type { ArchivedCandidate } from '../../../../src/contracts/ports/runtime/evolution/candidateArchive/archivedCandidate.ts';
import type { ModelPort } from '../../../../src/contracts/ports/model/model.ts';

/** 造最小候选。 */
const candidateOf = (name: string, source = 'twist'): Candidate => ({
  skill: { name, description: `desc-${name}`, instructions: `do ${name}` },
  source,
});

/** 造最小裁决。 */
const verdictOf = (candidate: Candidate, promoted = false): PromotionVerdict => ({
  candidate,
  promoted,
  score: 0.6,
  baselineScore: 0.1,
  safety: 'pass',
  reason: 'ok',
});

/** 覆盖率计量面桩：可指定本轮报告与快照。 */
class MeterStub implements CoverageMeter {
  public constructor(private readonly coverage: number) {}

  public wrap(_probe: Parameters<CoverageMeter['wrap']>[0]): (candidate: unknown) => Promise<number> {
    return async () => 1;
  }

  public report(): CoverageReportSurface {
    return this.reportDelta({ samples: 0, verified: 0 });
  }

  public snapshot(): CoverageSnapshot {
    return { samples: 1, verified: 1 };
  }

  public reportDelta(_since: CoverageSnapshot): CoverageReportSurface {
    return {
      samples: 1,
      verified: this.coverage,
      coverage: this.coverage,
      honestNote: `coverage=${String(this.coverage)}`,
    } as CoverageReportSurface;
  }
}

/** 内层控制器桩（本轮裁决由构造参数决定）。 */
class InnerControllerStub implements EvolutionController {
  public readonly autoRun = false;

  public constructor(private readonly verdicts: readonly PromotionVerdict[]) {}

  public async cycle(): Promise<readonly PromotionVerdict[]> {
    return this.verdicts;
  }

  public async evaluate(): Promise<never> {
    throw new Error('not used');
  }

  public budgetUsed(): { readonly generated: number; readonly maxCandidates: number } {
    return { generated: 0, maxCandidates: 0 };
  }
}

/** 准入器桩：塌缩与去重率可指定。 */
class AdmissionStub {
  public readonly temperature = 0.7;
  public readonly failureCount = 0;

  public constructor(private readonly collapsed: boolean) {}

  public admit(verdicts: readonly PromotionVerdict[]): {
    readonly verdicts: readonly PromotionVerdict[];
    readonly promoted: readonly Candidate[];
    readonly rejections: readonly never[];
    readonly collapsed: boolean;
    readonly distinctRatio: number;
    readonly proposals: readonly never[];
  } {
    return {
      verdicts,
      promoted: verdicts.filter((verdict) => verdict.promoted).map((verdict) => verdict.candidate),
      rejections: [],
      collapsed: this.collapsed,
      distinctRatio: this.collapsed ? 0.1 : 0.9,
      proposals: [],
    };
  }
}

/** 档案端口桩：固定返回给定复活条目，并记录冻结。 */
class ArchiveStub implements CandidateArchivePort {
  public readonly frozen: string[] = [];

  public constructor(private readonly revived: readonly ArchivedCandidate[]) {}

  public put(): void {
    // 入档不影响本测试关心的分支。
  }

  public elites(): readonly ArchivedCandidate[] {
    return [];
  }

  public freeze(key: string): boolean {
    this.frozen.push(key);
    return true;
  }

  public reviveFor(): readonly ArchivedCandidate[] {
    return this.revived;
  }
}

/** 模型桩：generate 抛错（生成失败 → 伪样本）。 */
class ThrowingModel {
  public async generate(): Promise<never> {
    throw new Error('model down');
  }
}

/** 模型桩：返回一段代码围栏（正常生成路径）。 */
class FencedModel {
  public async generate(): Promise<{ readonly text: string }> {
    return { text: '```ts\nconst x = 1;\n```' };
  }
}

test('RewardCoverageMeter：reset 清空累计计数，reportDelta 不因 reset 变负', async () => {
  const meter = new RewardCoverageMeter();
  const reward = meter.wrap({
    verify: async () => ({ reward: 1, verifiable: true, reason: 'pass' }),
  });
  assert.equal(await reward({}), 1);
  assert.equal(meter.report().coverage, 1);
  meter.reset();
  assert.equal(meter.report().samples, 0);
  assert.equal(meter.reportDelta({ samples: 5, verified: 5 }).coverage, 0);
});

test('BucketedCoverageMeter：reset 同时清空全局与各桶', async () => {
  const meter = new BucketedCoverageMeter();
  const reward = meter.wrap({
    verify: async () => ({ reward: 1, verifiable: true, reason: 'pass' }),
  });
  await reward({ meta: { source: 'twist:a+b' } });
  assert.ok(meter.snapshot().buckets !== undefined);
  meter.reset();
  assert.equal(meter.snapshot().samples, 0);
  assert.deepEqual(
    meter.snapshot().buckets?.map((bucket) => bucket.samples),
    [0],
    '桶本身保留但计数归零',
  );
});

test('ArchiveCurator：复核次数表达上限后淘汰最旧，复活数量仍如实', () => {
  const revived: ArchivedCandidate[] = Array.from(
    { length: ArchiveCurator.MAX_RECHECK_ENTRIES + 1 },
    (_, index) => ({
      candidate: candidateOf(`skill-${String(index)}`),
      bucketKey: 'b',
      score: 0.5,
      seq: index,
    }),
  );
  const archive = new ArchiveStub(revived);
  const curator = new ArchiveCurator({ archive, maxRecheckAttempts: 3 });
  const outcome = curator.update([verdictOf(candidateOf('current'))]);
  assert.equal(outcome.revived, ArchiveCurator.MAX_RECHECK_ENTRIES + 1);
  assert.deepEqual(archive.frozen, ['current']);
});

test('CascadeReward：静态否决时日志抛错被吞，仍返回 static-fail 且不 spawn', async () => {
  let innerCalls = 0;
  const cascade = new CascadeReward({
    inner: async () => {
      innerCalls += 1;
      return { reward: 1, verifiable: true, reason: 'pass' };
    },
  });
  const spy = vi.spyOn(log, 'debug').mockImplementation(() => {
    throw new Error('sink closed');
  });
  try {
    const verdict = await cascade.verify({ id: 'c1', code: '// empty generation', meta: {} });
    assert.equal(verdict.verifiable, false);
    assert.match(verdict.reason, /static-fail:empty/u);
    assert.equal(innerCalls, 0, '静态否决不得进入真实验证');
    assert.equal(cascade.stats().shortCircuited, 1);
  } finally {
    spy.mockRestore();
  }
});

test('CommandRewardProbe：缺省 spawn 视为 verified-fail，spawn 抛错视为不可验证', async () => {
  const defaulted = new CommandRewardProbe(() => 'node --version');
  const defaultVerdict = await defaulted.verify({});
  assert.equal(defaultVerdict.verifiable, true);
  assert.equal(defaultVerdict.reason, 'verified-fail');

  const throwing = new CommandRewardProbe(
    () => 'node --version',
    undefined,
    () => {
      throw new Error('spawn EPERM');
    },
  );
  const throwVerdict = await throwing.verify({});
  assert.equal(throwVerdict.verifiable, false);
  assert.match(throwVerdict.reason, /spawn-error/u);
});

test('RlvrController：无围栏原文、生成异常伪样本、默认门禁打分器', async () => {
  assert.equal(RlvrController.extractCodeFence('  plain code  '), 'plain code');

  const throwingSampler = RlvrController.modelRlvrSampler(
    new ThrowingModel() as unknown as ModelPort,
    2,
  );
  const failed = await Promise.resolve(throwingSampler.sample('p', 0));
  assert.equal(failed?.code, '// generation error');

  const fencedSampler = RlvrController.modelRlvrSampler(
    new FencedModel() as unknown as ModelPort,
    2,
  );
  const generated = await Promise.resolve(fencedSampler.sample('p', 1));
  assert.equal(generated?.code, 'const x = 1;');
  assert.equal(await fencedSampler.sample('p', 2), undefined);
  const noText = RlvrController.modelRlvrSampler({ name: 'empty', generate: async () => ({}) }, 1);
  assert.equal((await noText.sample('p', 0))?.code, '// empty generation');

  const score = RlvrController.defaultGateScore();
  const value = score(candidateOf('gate').skill);
  assert.ok(Number.isFinite(value));
});

test('RlvrEvolutionController：多样性塌缩输出告警，观测异常不连累裁决', async () => {
  const verdicts = [verdictOf(candidateOf('a'), true)];
  const controller = new RlvrEvolutionController({
    inner: new InnerControllerStub(verdicts),
    admission: new AdmissionStub(true) as never,
    meter: new MeterStub(0.9),
    minCoverage: 0.6,
  });
  const warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  try {
    const final = await controller.cycle();
    assert.equal(final.length, 1);
    assert.equal(controller.report()?.collapsed, true);
    assert.ok(warn.mock.calls.some((call) => String(call[0]).includes('diversity.collapse')));
  } finally {
    warn.mockRestore();
  }

  const info = vi.spyOn(log, 'info').mockImplementation(() => {
    throw new Error('logger broken');
  });
  try {
    const final = await controller.cycle();
    assert.equal(final.length, 1, '观测失败不得改变进化结果');
  } finally {
    info.mockRestore();
  }
});

