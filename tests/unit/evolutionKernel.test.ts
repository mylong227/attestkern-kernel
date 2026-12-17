/**
 * 进化内核判据（`EvolutionKernel`，L0 → L1，2026-11-08）。
 *
 * Kernel 是七环编排器，最重要的性质是**治理不变式**与**降级如实申报**。本套用例钉住：
 *  1. 缺件（信号 / 档案 / 重入 / 台账 / 晋升出口 / 还原出口）逐项进 `degraded`；
 *  2. **无快照不晋升**：缺台账时晋升裁决被 fail-closed 改写为未晋升（理由可读）；
 *  3. 正常路径：首个晋升者前落一次快照、每个晋升者一条 append、回调先应用后记账；
 *  4. 信号/蒸馏/档案/重入计数进体检报告；内层异常返回空流（不连累主任务）；
 *  5. 回滚：无台账抛错；有台账则产出还原计划并交给 `applyRestore`。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { EvolutionKernel } from '../../src/kernel/evolution/evolutionKernel.ts';
import { BucketedCandidateArchive } from '../../src/kernel/evolution/bucketedCandidateArchive.ts';
import { EliteReentryDiscovery } from '../../src/kernel/evolution/eliteReentryDiscovery.ts';
import type {
  Candidate,
  DiscoveryEngine,
  EvolutionController,
  PromotionLedgerPort,
  PromotionRecord,
  PromotionVerdict,
  SkillRestorePlan,
} from '../../src/contracts/ports/runtime/evolution.ts';
import type { EvolutionSignal } from '../../src/contracts/ports/runtime/evolution.ts';
import type { Skill } from '../../src/contracts/ports/skill/skill.ts';
import type { EvolutionSignalSourcePort } from '../../src/contracts/ports/runtime/evolution.ts';
import { ErrorCode, AttestError } from '../../src/contracts/errors/attestError.ts';

/** 造候选。 */
const candidate = (name: string): Candidate => ({
  skill: { name, description: name, instructions: name },
  source: `twist:${name}`,
});

/** 造裁决。 */
const verdict = (target: Candidate, promoted: boolean, score = 0.9): PromotionVerdict => ({
  candidate: target,
  promoted,
  score,
  baselineScore: 0.4,
  safety: 'pass',
  reason: promoted ? 'passed' : 'rejected',
});

/** 假内层控制器。 */
class FakeInner implements EvolutionController {
  public readonly autoRun = true;
  public batch: PromotionVerdict[] = [];
  public throwOnCycle = false;

  public async evaluate(target: Candidate): Promise<PromotionVerdict> {
    return (
      this.batch.find((entry) => entry.candidate.skill.name === target.skill.name) ??
      verdict(target, false)
    );
  }

  public async cycle(): Promise<readonly PromotionVerdict[]> {
    if (this.throwOnCycle) throw new Error('inner failed');
    return this.batch;
  }

  public budgetUsed(): { readonly generated: number; readonly maxCandidates: number } {
    return { generated: 1, maxCandidates: 5 };
  }
}

/** 假台账。 */
class FailingAppendLedger implements PromotionLedgerPort {
  public snapshots = 0;
  /** 追加失败的异常（缺省 = 普通写失败；测试可注入断链以验证归因分派）。 */
  public readonly failure: Error;

  public constructor(failure: Error = new Error('台账追加失败：链已断（fail-closed）')) {
    this.failure = failure;
  }

  public snapshotBefore(_skills: readonly Skill[]): number {
    this.snapshots += 1;
    return this.snapshots;
  }

  public append(_record: PromotionRecord): number {
    throw this.failure;
  }

  public rollback(seq: number): SkillRestorePlan {
    return { seq, skills: [] };
  }

  public verify(): { readonly ok: boolean; readonly count: number } {
    return { ok: false, count: 0 };
  }

  public list(): readonly [] {
    return [];
  }
}

class FakeLedger implements PromotionLedgerPort {
  public snapshots = 0;
  public rollbacks = 0;
  public readonly appends: PromotionRecord[] = [];

  public snapshotBefore(_skills: readonly Skill[]): number {
    this.snapshots += 1;
    return this.snapshots;
  }

  public append(record: PromotionRecord): number {
    this.appends.push(record);
    return 100 + this.appends.length;
  }

  public rollback(seq: number, apply?: (plan: SkillRestorePlan) => void): SkillRestorePlan {
    this.rollbacks += 1;
    const plan: SkillRestorePlan = { seq, skills: [{ name: 'restored', description: 'r', instructions: 'r' }] };
    apply?.(plan);
    return plan;
  }

  public verify(): { readonly ok: boolean; readonly count: number } {
    return { ok: true, count: this.appends.length };
  }

  public list(): readonly [] {
    return [];
  }
}

/** 假信号源。 */
class FakeSignals implements EvolutionSignalSourcePort {
  public rows: EvolutionSignal[] = [];
  public collect(): readonly EvolutionSignal[] {
    return this.rows;
  }
}

/** 空发现引擎（重入通道需要内层）。 */
const emptyDiscovery = (): DiscoveryEngine => ({
  nextCandidates: () => [],
  budgetUsed: () => ({ generated: 0, maxCandidates: 0 }),
});

test('缺件降级申报：四个环 + 两个出口缺什么报什么（R4/p10-3）', async () => {
  const kernel = new EvolutionKernel({ inner: new FakeInner() });
  await kernel.cycle();
  const report = kernel.report();
  assert.ok(report !== undefined);
  assert.deepEqual(report.degraded, [
    'signal-source:missing',
    'candidate-archive:missing',
    'elite-reentry:missing',
    'promotion-ledger:missing',
    'promote-hook:missing',
    'restore-applier:missing',
  ]);
});

test('无快照不晋升：缺台账时晋升裁决被改写为未晋升（fail-closed）', async () => {
  const inner = new FakeInner();
  const rejected = verdict(candidate('b'), false);
  inner.batch = [verdict(candidate('a'), true), rejected];
  const kernel = new EvolutionKernel({ inner });
  const verdicts = await kernel.cycle();
  assert.deepEqual(verdicts[1], rejected);
  assert.equal(verdicts[0]?.promoted, false);
  assert.match(verdicts[0]?.reason ?? '', /台账缺失|无快照不晋升/u);
  assert.equal(kernel.report()?.promoted, 0);
});

test('正常晋升：快照一次、逐条 append、先回调后记账', async () => {
  const inner = new FakeInner();
  inner.batch = [verdict(candidate('a'), true), verdict(candidate('b'), true)];
  const ledger = new FakeLedger();
  const calls: string[] = [];
  const kernel = new EvolutionKernel({
    inner,
    ledger,
    skillsProvider: () => [],
    onPromote: (target) => calls.push(target.skill.name),
  });
  const verdicts = await kernel.cycle();
  assert.deepEqual(verdicts.map((entry) => entry.promoted), [true, true]);
  assert.equal(ledger.snapshots, 1, '首个晋升者之前只落一次快照');
  assert.deepEqual(ledger.appends.map((record) => record.name), ['a', 'b']);
  assert.deepEqual(calls, ['a', 'b']);
  assert.equal(kernel.report()?.promoted, 2);
  assert.equal(kernel.report()?.snapshotSeq, 1);
});

test('台账追加失败：verdict 如实翻转为未晋升（账实一致，M53 账本补偿）', async () => {
  const inner = new FakeInner();
  inner.batch = [verdict(candidate('a'), true), verdict(candidate('b'), true)];
  const failing = new FailingAppendLedger();
  const kernel = new EvolutionKernel({
    inner,
    ledger: failing,
    skillsProvider: () => [],
    onPromote: () => undefined,
  });
  const verdicts = await kernel.cycle();
  // onPromote 已应用（技能表已变）后 append 抛错 ⇒ verdict 如实翻转 promoted:false，
  // 报告计数不再计 promoted（verdict 流与账一致——S3 的「无台账不生效」覆盖失败台账）。
  assert.deepEqual(verdicts.map((entry) => entry.promoted), [false, false]);
  assert.match(verdicts[0]?.reason ?? '', /追加失败/u);
  assert.equal(kernel.report()?.promoted, 0);
});

test('pluginRegistry.sanitizeName：非法 manifest 名回退安全占位（../ 逃逸 plugin-store 修复）', async () => {
  const { PluginRegistry } = await import('../../src/kernel/plugin/pluginRegistry.ts');
  assert.equal(PluginRegistry.sanitizeName('../evil'), 'plugin');
  assert.equal(PluginRegistry.sanitizeName('../../x'), 'plugin');
  assert.equal(PluginRegistry.sanitizeName('ok-name.1'), 'ok-name.1');
});

test('内层异常：返回空裁决流（不连累主任务）', async () => {
  const inner = new FakeInner();
  inner.throwOnCycle = true;
  const kernel = new EvolutionKernel({ inner });
  assert.deepEqual(await kernel.cycle(), []);
});

test('信号与蒸馏：失败提案与工作流模板进入体检报告', async () => {
  const signals = new FakeSignals();
  signals.rows = [
    { kind: 'failure', key: 'k', evidence: 'e', provenance: 'production', failure: { kind: 'gate:delta', location: 'a.ts', message: 'boom' } },
    { kind: 'failure', key: 'k', evidence: 'e', provenance: 'production', failure: { kind: 'gate:delta', location: 'a.ts', message: 'boom' } },
    { kind: 'failure', key: 'k', evidence: 'e', provenance: 'production', failure: { kind: 'gate:delta', location: 'a.ts', message: 'boom' } },
    { kind: 'success', key: 'alpha|beta', evidence: 'e', provenance: 'production', success: { combination: ['alpha', 'beta'] } },
  ];
  const kernel = new EvolutionKernel({ inner: new FakeInner(), signals, failureThreshold: 3 });
  // 同一组合需要 3 次才成模板候选：跑三轮（信号源每次返回全量，游标在采集器内，故换策略——
  // 这里每轮换一条成功信号即可：三次相同组合）。
  await kernel.cycle();
  signals.rows = [
    { kind: 'success', key: 'alpha|beta', evidence: 'e', provenance: 'production', success: { combination: ['alpha', 'beta'] } },
    { kind: 'success', key: 'alpha|beta', evidence: 'e', provenance: 'production', success: { combination: ['alpha', 'beta'] } },
  ];
  await kernel.cycle();
  const report = kernel.report();
  assert.ok(report !== undefined);
  assert.ok(report.proposals.length >= 1, '失败提案应出现在报告里');
  assert.equal(report.workflowTemplates.length, 1, '成功侧候选必须可观测');
  assert.match(report.workflowTemplates[0] ?? '', /^wf-/u, '模板候选名由蒸馏器确定性生成');
});

test('档案与重入：上轮冻结者在本轮活跃桶复活并排入重入队列', async () => {
  const inner = new FakeInner();
  inner.batch = [verdict(candidate('a'), false)];
  const archive = new BucketedCandidateArchive({ maxPerBucket: 8 });
  const reentry = new EliteReentryDiscovery({ inner: emptyDiscovery(), maxReentryPerCycle: 4 });
  const ledger = new FakeLedger();
  const kernel = new EvolutionKernel({
    inner,
    archive,
    reentry,
    ledger,
    skillsProvider: () => [],
    bucketFor: () => 'bucket',
  });

  await kernel.cycle();
  assert.equal(kernel.report()?.archived, 1);
  assert.equal(kernel.report()?.revived, 0);

  inner.batch = [verdict(candidate('b'), false)];
  await kernel.cycle();
  assert.equal(kernel.report()?.revived, 1, '上轮 rejected 的 a 应在本轮同桶复活');
  assert.equal(reentry.pending(), 1, '复活者进入重入队列');
});

test('回滚：缺台账抛错；有台账产出计划并交给 applyRestore', () => {
  const without = new EvolutionKernel({ inner: new FakeInner() });
  assert.throws(() => without.rollback(1), /台账缺失/u);
  const noRestore = new EvolutionKernel({ inner: new FakeInner(), ledger: new FakeLedger() });
  assert.throws(() => noRestore.rollback(1), /还原执行口缺失/u);

  const ledger = new FakeLedger();
  const applied: SkillRestorePlan[] = [];
  const kernel = new EvolutionKernel({
    inner: new FakeInner(),
    ledger,
    skillsProvider: () => [],
    applyRestore: (plan) => applied.push(plan),
  });
  const plan = kernel.rollback(7);
  assert.equal(plan.seq, 7);
  assert.equal(plan.skills[0]?.name, 'restored');
  assert.equal(applied.length, 1);
});

test('转发：evaluate / budgetUsed / autoRun', async () => {
  const inner = new FakeInner();
  inner.batch = [verdict(candidate('a'), true)];
  const kernel = new EvolutionKernel({ inner });
  const produced = await kernel.evaluate(candidate('a'));
  assert.equal(produced.promoted, true);
  assert.deepEqual(kernel.budgetUsed(), { generated: 1, maxCandidates: 5 });
  assert.equal(kernel.autoRun, true);
  assert.equal(kernel.report(), undefined, '未跑过 cycle 时无报告');
});

test('CR2 M10：onPromote 失败 ⇒ 台账回滚补偿、本批判为未晋升', async () => {
  const inner = new FakeInner();
  inner.batch = [verdict(candidate('a'), true), verdict(candidate('b'), true)];
  const ledger = new FakeLedger();
  const restored: SkillRestorePlan[] = [];
  const kernel = new EvolutionKernel({
    inner,
    ledger,
    skillsProvider: () => [],
    onPromote: (target) => {
      if (target.skill.name === 'b') throw new Error('registry replace failed');
    },
    applyRestore: (plan) => restored.push(plan),
  });
  const verdicts = await kernel.cycle();
  // a 已入账并应用，b 入账后应用失败 ⇒ 用本轮快照回滚补偿，并把本批判为未晋升。
  assert.equal(ledger.appends.length, 2, '先入账后应用：两次 append 都已发生');
  assert.equal(ledger.rollbacks, 1, '应用失败必须补偿回滚');
  assert.equal(restored.length, 1, '补偿回滚必须真正执行还原（不是只记账）');
  assert.deepEqual(verdicts.map((entry) => entry.promoted), [false, false]);
  assert.equal(kernel.report()?.promoted, 0);
  assert.match(verdicts[1]?.reason ?? '', /evolution\.promote\.apply-failed/u, '应用失败给机读码');
  assert.match(verdicts[1]?.reason ?? '', /已恢复快照/u);
});

test('R4/p10-2：补偿回滚失败 ⇒ 记 restore-failed 机读码，绝不宣称已恢复快照', async () => {
  const inner = new FakeInner();
  inner.batch = [verdict(candidate('a'), true)];
  const ledger = new FakeLedger();
  const kernel = new EvolutionKernel({
    inner,
    ledger,
    skillsProvider: () => [],
    onPromote: () => {
      throw new Error('registry replace failed');
    },
    applyRestore: () => {
      throw new Error('restore exploded');
    },
  });
  const verdicts = await kernel.cycle();
  assert.equal(ledger.rollbacks, 1, '补偿仍必须尝试回滚');
  assert.equal(verdicts[0]?.promoted, false);
  assert.match(
    verdicts[0]?.reason ?? '',
    /evolution\.compensation\.restore-failed/u,
    '补偿失败必须给机读码',
  );
  assert.match(verdicts[0]?.reason ?? '', /账实可能不一致/u);
  assert.doesNotMatch(verdicts[0]?.reason ?? '', /已恢复快照/u, '回滚失败时不得宣称已恢复');
  assert.equal(kernel.report()?.promoted, 0);
});

test('R4/p10-3：未装配 applyRestore 时应用失败不得宣称已恢复（补偿不可落地）', async () => {
  const inner = new FakeInner();
  inner.batch = [verdict(candidate('a'), true)];
  const ledger = new FakeLedger();
  const kernel = new EvolutionKernel({
    inner,
    ledger,
    skillsProvider: () => [],
    onPromote: () => {
      throw new Error('registry replace failed');
    },
  });
  const verdicts = await kernel.cycle();
  assert.equal(ledger.rollbacks, 0, '没有还原执行口 ⇒ 不写「没发生的还原」记录');
  assert.match(verdicts[0]?.reason ?? '', /evolution\.compensation\.restore-failed/u);
  assert.doesNotMatch(verdicts[0]?.reason ?? '', /已恢复快照/u);
  assert.ok(kernel.report()?.degraded.includes('restore-applier:missing'));
});

test('R4/p10-5：入账失败按错误类型分派机读原因（链断 ≠ 写失败 ≠ 缺配置）', async () => {
  const run = async (ledger: PromotionLedgerPort): Promise<string> => {
    const inner = new FakeInner();
    inner.batch = [verdict(candidate('a'), true)];
    const kernel = new EvolutionKernel({
      inner,
      ledger,
      skillsProvider: () => [],
      onPromote: () => undefined,
    });
    const verdicts = await kernel.cycle();
    return verdicts[0]?.reason ?? '';
  };
  const writeFailed = await run(new FailingAppendLedger(new Error('ENOSPC: no space left')));
  assert.match(writeFailed, /evolution\.ledger\.write-failed/u);
  assert.doesNotMatch(writeFailed, /台账缺失/u, '不得把写失败说成缺配置');
  const broken = await run(
    new FailingAppendLedger(new AttestError(ErrorCode.STORAGE_CORRUPT, '台账链已断裂')),
  );
  assert.match(broken, /evolution\.ledger\.broken/u);
  assert.match(broken, /verify 取证/u);
});
