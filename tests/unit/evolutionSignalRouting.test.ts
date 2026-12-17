/**
 * 进化信号链路判据（`EvolutionSignalCollector` + `SignalIngestor`，L0 → L1，2026-11-08）。
 *
 * 链路职责：production 遥测行 → 确定性信号 → 失败挖掘（防再犯）与成功蒸馏（流程复用）。
 * 本套用例钉住：
 *  1. 来源纪律：只有 production 成信号；seed-bootstrap 消费游标但**不产出**；
 *  2. verdict 映射：fail/constrained → failure；pass 且 skills ≥2 → success（组合去重升序）；
 *  3. 游标与有界：同一行绝不重复出信号；`maxBatch` 限制单次消费量；
 *  4. 失败挖掘：同签名累计到阈值才升格提案；`maxFailureRecords` 有界截断最旧；
 *  5. 成功蒸馏：同一组合达到频次阈值才成工作流模板候选。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { EvolutionSignalCollector } from '../../src/kernel/evolution/evolutionSignalCollector.ts';
import { SignalIngestor } from '../../src/kernel/evolution/signalIngestor.ts';
import { SuccessPatternDistiller } from '../../src/kernel/evolution/successPatternDistiller.ts';
import type { EvolutionSignal } from '../../src/contracts/ports/runtime/evolution.ts';
import type { RuntimeObservation } from '../../src/contracts/ports/runtime/runtimeTelemetry/runtimeObservation.ts';
import type { RuntimeTelemetryPort } from '../../src/contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import type { TelemetryProvenance } from '../../src/contracts/ports/runtime/runtimeTelemetry/telemetryProvenance.ts';

/** 造一条观测行。 */
const row = (
  seq: number,
  verdict: 'pass' | 'fail' | 'constrained',
  options: {
    readonly provenance?: TelemetryProvenance;
    readonly skills?: readonly unknown[];
    readonly kind?: string;
    readonly operator?: string;
    readonly metrics?: Record<string, number>;
  } = {},
): RuntimeObservation => ({
  id: `obs-${String(seq)}`,
  ts: '2026-11-08T00:00:00.000Z',
  kind: 'cycle',
  operator: options.operator ?? 'confinement',
  configSnapshot: options.skills === undefined ? {} : { skills: options.skills },
  metrics: options.metrics ?? { tokens: 10 },
  verdict,
  provenance: options.provenance ?? 'production',
  seq,
});

/** 假遥测端口（read 可抛错，供 fail-soft 判据）。 */
class FakeTelemetry {
  public rows: RuntimeObservation[] = [];
  public throwOnRead = false;

  public readonly port = {
    name: 'fake',
    record: (): number | undefined => undefined,
    read: (): readonly RuntimeObservation[] => {
      if (this.throwOnRead) throw new Error('read failed');
      return this.rows;
    },
    verify: () => ({ ok: true, entries: 0, head: undefined }),
  } as unknown as RuntimeTelemetryPort;
}

/** 造失败信号。 */
const failureSignal = (kind: string, location: string, message = 'boom'): EvolutionSignal => ({
  kind: 'failure',
  key: `${kind} × ${location}`,
  evidence: message,
  provenance: 'production',
  failure: { kind, location, message },
});

/** 造成功信号。 */
const successSignal = (
  combination: readonly string[],
  provenance: TelemetryProvenance = 'production',
): EvolutionSignal => ({
  kind: 'success',
  key: [...combination].sort().join('|'),
  evidence: 'ok',
  provenance,
  success: { combination },
});

test('采集不从缺少技能的成功记录推断组合，空指标不生成虚构数据', () => {
  const telemetry = new FakeTelemetry();
  telemetry.rows = [row(1, 'pass'), row(2, 'fail', { metrics: {} })];
  const signals = new EvolutionSignalCollector({ telemetry: telemetry.port }).collect();
  assert.equal(signals.length, 1);
  assert.ok(signals[0]?.failure);
  assert.doesNotMatch(signals[0].failure.message, /metrics:/u);
});

test('采集：fail/constrained → failure，pass+skills → success（组合去重升序）', () => {
  const telemetry = new FakeTelemetry();
  telemetry.rows = [
    row(1, 'fail', { metrics: { b: 2, a: 1 } }),
    row(2, 'constrained', { operator: 'oobleck' }),
    row(3, 'pass', { skills: ['beta', 'alpha', 'beta'] }),
    row(4, 'pass', { skills: ['only-one'] }),
  ];
  const signals = new EvolutionSignalCollector({ telemetry: telemetry.port }).collect();
  assert.equal(signals.length, 3);
  assert.equal(signals[0]?.kind, 'failure');
  assert.equal(signals[0]?.key, 'telemetry:cycle × confinement');
  assert.match(signals[0]?.failure?.message ?? '', /metrics: a=1;b=2/u);
  assert.equal(signals[1]?.kind, 'failure');
  assert.equal(signals[2]?.kind, 'success');
  assert.deepEqual(signals[2]?.success?.combination, ['alpha', 'beta']);
  assert.equal(signals[2]?.key, 'alpha|beta');
});

test('来源纪律 + 游标：production 才产出；同一行不重复出信号', () => {
  const telemetry = new FakeTelemetry();
  telemetry.rows = [
    row(1, 'fail', { provenance: 'seed-bootstrap' }),
    row(2, 'fail', { provenance: 'synthetic-lab' }),
    row(3, 'fail'),
  ];
  const collector = new EvolutionSignalCollector({ telemetry: telemetry.port });
  const first = collector.collect();
  assert.equal(first.length, 1, '只有 production 行成信号');
  assert.deepEqual(collector.collect(), [], '游标已推进，不重复消费');
});

test('有界消费：maxBatch 限制单次新行数，下次续读', () => {
  const telemetry = new FakeTelemetry();
  telemetry.rows = [row(1, 'fail'), row(2, 'fail'), row(3, 'fail')];
  const collector = new EvolutionSignalCollector({ telemetry: telemetry.port, maxBatch: 2 });
  assert.equal(collector.collect().length, 2);
  assert.equal(collector.collect().length, 1);
  assert.equal(collector.collect().length, 0);
});

test('fail-soft：遥测缺失 / 读取抛错都返回空流', () => {
  assert.deepEqual(new EvolutionSignalCollector().collect(), []);
  const telemetry = new FakeTelemetry();
  telemetry.throwOnRead = true;
  assert.deepEqual(new EvolutionSignalCollector({ telemetry: telemetry.port }).collect(), []);
});

test('失败挖掘：同签名到阈值才升格，阈值以下无提案', () => {
  const below = new SignalIngestor({ failureThreshold: 3 });
  below.ingest([failureSignal('gate:delta', 'src/a.ts'), failureSignal('gate:delta', 'src/a.ts')]);
  assert.deepEqual(below.proposals(), []);

  const reached = new SignalIngestor({ failureThreshold: 3 });
  const outcome = reached.ingest([
    failureSignal('gate:delta', 'src/a.ts', 'delta too high'),
    failureSignal('gate:delta', 'src/a.ts', 'delta too high'),
    failureSignal('gate:delta', 'src/a.ts', 'delta too high'),
  ]);
  assert.equal(outcome.failures, 3);
  const proposals = reached.proposals();
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0]?.signatureKey, 'gate:delta × src');
  assert.equal(proposals[0]?.occurrences, 3);
});

test('失败记录有界：maxFailureRecords 截断最旧（只保留最近记录）', () => {
  const ingestor = new SignalIngestor({ failureThreshold: 1, maxFailureRecords: 1 });
  ingestor.ingest([
    failureSignal('gate:delta', 'a.ts'),
    failureSignal('test:assert', 'b.ts'),
    failureSignal('eval:passk', 'c.ts'),
  ]);
  const proposals = ingestor.proposals();
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0]?.signatureKey, 'eval:passk × c.ts');
});

test('成功蒸馏：同一组合达到频次阈值才成工作流模板候选', () => {
  const distiller = new SuccessPatternDistiller({ frequencyThreshold: 2 });
  const ingestor = new SignalIngestor({ distiller });
  const outcome = ingestor.ingest([
    successSignal(['alpha', 'beta']),
    successSignal(['beta', 'alpha']),
    successSignal(['gamma', 'delta']),
  ]);
  assert.equal(outcome.successes, 3);
  assert.equal(outcome.distilled, 3);
  const candidates = ingestor.workflowTemplateProposals();
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.frequency, 2);
  assert.match(candidates[0]?.signature ?? '', /alpha\|beta|beta\|alpha/u);
});

test('未接蒸馏器时成功侧模板候选恒空（零行为变更）', () => {
  const ingestor = new SignalIngestor();
  const outcome = ingestor.ingest([successSignal(['alpha', 'beta'])]);
  assert.equal(outcome.successes, 1);
  assert.equal(outcome.distilled, 0);
  assert.deepEqual(ingestor.workflowTemplateProposals(), []);
});
