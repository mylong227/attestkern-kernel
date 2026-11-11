/**
 * 属性判据：M47 共形证据的离线重算与篡改检出。
 *
 * 对随机校准集：
 *  1. 由单元算出的阈值写进快照/决策后，复核器**必须通过**；
 *  2. 改单元（摘要不再匹配）、改决策阈值、改风险分**必须**至少命中一条问题码。
 *
 * 固定 seed；单元分数避开 0（阈值 0 时不存在 `riskScore < threshold` 的放行样本）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ConformalRiskCalibrator, type CalibrationUnit } from '../../src/kernel/security/conformalRiskCalibrator.ts';
import { ConformalEvidenceBuilder } from '../../src/kernel/security/conformalEvidenceBuilder.ts';
import { ConformalAatVerifier } from '../../src/kernel/receipts/conformalAatVerifier.ts';
import type { AatRecord } from '../../src/contracts/ports/receipts/aat.ts';
import { property, type Random } from './harness.ts';

/** 造快照 + 决策两条 AAT 记录（链字段留空——复核器不做链校验）。 */
const recordsOf = (units: readonly CalibrationUnit[], alpha: number, minCalibration: number): AatRecord[] => {
  const result = ConformalRiskCalibrator.threshold(units, alpha, minCalibration);
  assert.equal(result.calibrated, true, '属性样本必须先可校准');
  const digest = ConformalEvidenceBuilder.unitsDigest(units);
  const snapshotId = ConformalEvidenceBuilder.snapshotId({
    effectClass: 'READ_ONLY',
    alpha,
    minCalibration,
    units,
    globalDigest: digest,
  });
  const riskScore = result.threshold * 0.5;
  const base = {
    timestamp: '2026-11-11T00:00:00.000Z',
    agentId: 'urn:agent:test',
    agentVersion: '0.1.0',
    sessionId: 'sess-property',
    trustLevel: 'L0' as const,
    parentRecordId: null,
    prevHash: null,
    recordPhase: 'pre_execution' as const,
  };
  return [
    {
      ...base,
      recordId: 'snap-1',
      actionType: 'lifecycle',
      actionDetail: {
        event: 'calibration_snapshot',
        snapshot_id: snapshotId,
        effect_class: 'READ_ONLY',
        alpha,
        min_calibration: minCalibration,
        digest,
        global_digest: digest,
        threshold: result.threshold,
        unit_count: units.length,
        units,
      },
      outcome: 'success',
      sequenceNumber: 0,
    },
    {
      ...base,
      recordId: 'dec-1',
      actionType: 'decision',
      actionDetail: {
        evaluator_id: 'tool-gate+conformal',
        conformal: {
          alpha,
          threshold: result.threshold,
          risk_score: riskScore,
          effect_class: 'READ_ONLY',
          calibration_digest: digest,
          class_digest: digest,
          calibration_snapshot_id: snapshotId,
          unit_count: units.length,
        },
      },
      outcome: 'success',
      sequenceNumber: 1,
    },
  ];
};

/** 随机校准集（分数避开 0；含少量不利样本）。 */
const nextUnits = (random: Random): CalibrationUnit[] =>
  Array.from({ length: random.int(30, 120) }, () => ({
    score: 0.05 + random.next() * 0.9,
    adverse: (random.next() < 0.2 ? 1 : 0) as 0 | 1,
  }));

test('m47.property：随机校准集的证据可离线重算', () => {
  property('共形证据重算', 0x47c0, 200, (random) => {
    const units = nextUnits(random);
    const alpha = 0.05 + random.next() * 0.45;
    const alphaWithBudget = ConformalRiskCalibrator.threshold(units, alpha, 1);
    if (!alphaWithBudget.calibrated) return;
    const records = recordsOf(units, alpha, 1);
    const verdict = ConformalAatVerifier.verify(records);
    assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
    assert.equal(verdict.checkedDecisions, 1);
    assert.equal(verdict.snapshots, 1);
  });
});

test('m47.property：改单元/决策阈值/风险分至少命中一条问题码', () => {
  property('共形证据篡改', 0x47c1, 150, (random) => {
    const units = nextUnits(random);
    const alpha = 0.05 + random.next() * 0.45;
    if (!ConformalRiskCalibrator.threshold(units, alpha, 1).calibrated) return;
    const records = recordsOf(units, alpha, 1);

    const tamperedUnits = records.map((record, index) => {
      if (index !== 0) return record;
      const copied = (record.actionDetail['units'] as CalibrationUnit[]).map((unit) => ({ ...unit }));
      copied[0] = { ...copied[0]!, adverse: copied[0]!.adverse === 1 ? 0 : 1 };
      return { ...record, actionDetail: { ...record.actionDetail, units: copied } };
    });
    assert.equal(ConformalAatVerifier.verify(tamperedUnits).ok, false);

    const tamperedThreshold = records.map((record, index) => {
      if (index !== 1) return record;
      const conformal = record.actionDetail['conformal'] as Record<string, unknown>;
      return {
        ...record,
        actionDetail: { ...record.actionDetail, conformal: { ...conformal, threshold: 1 } },
      };
    });
    assert.equal(ConformalAatVerifier.verify(tamperedThreshold).ok, false);

    const tamperedRisk = records.map((record, index) => {
      if (index !== 1) return record;
      const conformal = record.actionDetail['conformal'] as Record<string, unknown>;
      return {
        ...record,
        actionDetail: { ...record.actionDetail, conformal: { ...conformal, risk_score: 1 } },
      };
    });
    assert.equal(ConformalAatVerifier.verify(tamperedRisk).ok, false);
  });
});
