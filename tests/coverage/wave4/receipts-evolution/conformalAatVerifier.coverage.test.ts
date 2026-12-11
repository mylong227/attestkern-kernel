/**
 * 覆盖补测：`src/kernel/receipts/conformalAatVerifier.ts`（AAT 共形证据离线复核）。
 *
 * 既有判据走的是「真实内核导出 → 复核」端到端；这里补的是**外部输入守护面**：
 *  - 单元事件条数 / 单类单元数 / 证据总量 / 保留态总量 四道上限；
 *  - full/delta 两种单元事件的缺失字段与非法单元；
 *  - 快照数值范围（alpha/threshold/min_calibration/unit_count）；
 *  - 决策风险特征与 `tool_name` 不符；
 *  - 同一快照被多条决策引用时命中已校验缓存（不重复重算）。
 *
 * 大数组用例共用同一个 unit 引用（只占指针，避免真的构造百万对象），
 * 因此这些预算分支可以低成本、确定性地触发。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ConformalAatVerifier } from '../../../../src/kernel/receipts/conformalAatVerifier.ts';
import { ConformalEvidenceBuilder } from '../../../../src/kernel/security/conformalEvidenceBuilder.ts';
import { ConformalRiskCalibrator } from '../../../../src/kernel/security/conformalRiskCalibrator.ts';
import { ToolRiskScorer } from '../../../../src/kernel/security/toolRiskScorer.ts';
import { CALIBRATION_CLASSES } from '../../../../src/kernel/security/autonomyCalibrator.ts';
import type { AatRecord } from '../../../../src/contracts/ports/receipts/aat/aatRecord.ts';
import type { CalibrationUnit } from '../../../../src/contracts/ports/security/calibrationUnit.ts';

/** 单类单元硬上限的 16 倍余量（与复核器内部的 MAX_EVIDENCE_UNITS 同源推导）。 */
const PER_CLASS_CAP = 65_536;
/** 单份 AAT 的证据总量上限（复核器内部常量）。 */
const TOTAL_CAP = 1_000_000;

/** 造一条最小 AAT 记录（复核器只读 actionType / recordId / actionDetail）。 */
const recordOf = (
  actionDetail: Record<string, unknown>,
  actionType = 'lifecycle',
  recordId = 'rec-1',
): AatRecord => ({ actionType, recordId, actionDetail }) as unknown as AatRecord;

/** 全类单元表（三个类都必须出现，形状守卫要求）。 */
const unitsTable = (readOnly: readonly CalibrationUnit[] = []): Record<string, readonly CalibrationUnit[]> => ({
  READ_ONLY: readOnly,
  STATE_MUTATING: [],
  PRIVILEGED_ACTUATE: [],
});

/** 一条 full 单元事件。 */
const fullUnitsRecord = (
  snapshotId: string,
  table: Record<string, readonly CalibrationUnit[]>,
  recordId = `units-${snapshotId}`,
): AatRecord =>
  recordOf(
    {
      event: 'calibration_units',
      snapshot_id: snapshotId,
      base_snapshot_id: null,
      mode: 'full',
      units_by_class: table,
    },
    'lifecycle',
    recordId,
  );

/** 一条 delta 单元事件。 */
const deltaUnitsRecord = (
  snapshotId: string,
  baseSnapshotId: string | null,
  appended: Record<string, readonly CalibrationUnit[]> | undefined,
  recordId = `delta-${snapshotId}`,
): AatRecord =>
  recordOf(
    {
      event: 'calibration_units',
      snapshot_id: snapshotId,
      base_snapshot_id: baseSnapshotId,
      mode: 'delta',
      ...(appended === undefined ? {} : { appended_by_class: appended }),
    },
    'lifecycle',
    recordId,
  );

/** 合法快照 + 单元 + 决策三件套（用于缓存/风险特征分支）。 */
const validTriple = (): {
  readonly units: AatRecord;
  readonly snapshot: AatRecord;
  readonly decision: AatRecord;
  readonly snapshotId: string;
} => {
  const unit: CalibrationUnit = { score: 0.9, adverse: 0 };
  const readOnly = new Array<CalibrationUnit>(30).fill(unit);
  const alpha = 0.5;
  const minCalibration = 1;
  const classDigest = ConformalEvidenceBuilder.unitsDigest(readOnly);
  const globalDigest = ConformalEvidenceBuilder.unitsDigest(readOnly);
  const threshold = ConformalRiskCalibrator.threshold(readOnly, alpha, minCalibration).threshold;
  const snapshotId = ConformalEvidenceBuilder.snapshotId({
    effectClass: 'READ_ONLY',
    alpha,
    minCalibration,
    units: readOnly,
    globalDigest,
  });
  const features = ToolRiskScorer.featuresOf({ toolName: 'read_file', args: { path: 'a.txt' } } as never);
  const decision = recordOf(
    {
      evaluator_id: 'tool-gate+conformal',
      tool_name: features.toolName,
      conformal: {
        alpha,
        threshold,
        risk_score: ToolRiskScorer.scoreOf(features),
        effect_class: 'READ_ONLY',
        calibration_digest: globalDigest,
        class_digest: classDigest,
        calibration_snapshot_id: snapshotId,
        unit_count: 30,
        risk_features: {
          tool_name: features.toolName,
          arg_keys: features.argKeys,
          intent_kind: features.intentKind,
          intent_risk: features.intentRisk,
          mutating: features.mutating,
        },
        risk_model_digest: ToolRiskScorer.modelDigest(),
      },
    },
    'decision',
    'decision-1',
  );
  const snapshot = recordOf(
    {
      event: 'calibration_snapshot',
      snapshot_id: snapshotId,
      effect_class: 'READ_ONLY',
      alpha,
      min_calibration: minCalibration,
      digest: classDigest,
      global_digest: globalDigest,
      threshold,
      unit_count: 30,
    },
    'lifecycle',
    'snapshot-1',
  );
  return { units: fullUnitsRecord(snapshotId, unitsTable(readOnly)), snapshot, decision, snapshotId };
};

test('合法三件套：复核通过，且第二条决策命中快照校验缓存', () => {
  const { units, snapshot, decision } = validTriple();
  const verdict = ConformalAatVerifier.verify([units, snapshot, decision, decision]);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.checkedDecisions, 2);
  assert.equal(verdict.snapshots, 1);
});

test('单元事件条数上限：超过 16384 条后如实报 CONFORMAL_UNITS_INVALID', () => {
  const records: AatRecord[] = [];
  for (let index = 0; index < 16_385; index += 1) {
    records.push(fullUnitsRecord(`s-${String(index)}`, unitsTable(), `units-${String(index)}`));
  }
  const verdict = ConformalAatVerifier.verify(records);
  assert.equal(verdict.ok, false);
  const exceeded = verdict.problems.filter(
    (problem) => problem.code === 'CONFORMAL_UNITS_INVALID' && problem.detail.includes('exceed bound'),
  );
  assert.equal(exceeded.length, 1, '只允许超出一次（首条越界记录）');
});

test('单元事件形状：非法形状 / full 缺 units_by_class / delta 缺 base 或 appended', () => {
  const malformed = ConformalAatVerifier.verify([recordOf({ event: 'calibration_units' })]);
  assert.ok(malformed.problems.some((problem) => problem.code === 'CONFORMAL_FIELD_INVALID'));

  const missingFullUnits = ConformalAatVerifier.verify([
    recordOf({
      event: 'calibration_units',
      snapshot_id: 's1',
      base_snapshot_id: null,
      mode: 'full',
    }),
  ]);
  assert.ok(
    missingFullUnits.problems.some(
      (problem) => problem.code === 'CONFORMAL_UNITS_MISSING' && problem.detail.includes('no units_by_class'),
    ),
    JSON.stringify(missingFullUnits.problems),
  );

  const missingDeltaParts = ConformalAatVerifier.verify([deltaUnitsRecord('d1', null, undefined)]);
  assert.ok(
    missingDeltaParts.problems.some(
      (problem) => problem.code === 'CONFORMAL_UNITS_MISSING' && problem.detail.includes('base/appended'),
    ),
    JSON.stringify(missingDeltaParts.problems),
  );

  const ghostBase = ConformalAatVerifier.verify([deltaUnitsRecord('d2', 'ghost', {})]);
  assert.ok(
    ghostBase.problems.some(
      (problem) => problem.code === 'CONFORMAL_UNITS_MISSING' && problem.detail.includes('has no units'),
    ),
    JSON.stringify(ghostBase.problems),
  );
});

test('delta 合并后含非法单元 ⇒ CONFORMAL_UNITS_INVALID', () => {
  const base = fullUnitsRecord('base', unitsTable([{ score: 0.5, adverse: 0 }]));
  const badAppended = deltaUnitsRecord('merged', 'base', {
    READ_ONLY: [{ score: 2, adverse: 0 }],
  });
  const verdict = ConformalAatVerifier.verify([base, badAppended]);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'CONFORMAL_UNITS_INVALID'));
});

test('证据总量上限：多条 196608 单元的 full 记录累加超过 100 万', () => {
  const unit: CalibrationUnit = { score: 0.1, adverse: 0 };
  const bigClass = new Array<CalibrationUnit>(PER_CLASS_CAP).fill(unit);
  const table = {
    READ_ONLY: bigClass,
    STATE_MUTATING: bigClass,
    PRIVILEGED_ACTUATE: bigClass,
  };
  const records: AatRecord[] = [];
  for (let index = 0; index < 6; index += 1) {
    records.push(fullUnitsRecord(`big-${String(index)}`, table, `big-${String(index)}`));
  }
  const verdict = ConformalAatVerifier.verify(records);
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.problems.some(
      (problem) => problem.code === 'CONFORMAL_UNITS_INVALID' && problem.detail.includes('total units'),
    ),
    JSON.stringify(verdict.problems),
  );
  assert.ok(
    6 * 3 * PER_CLASS_CAP > TOTAL_CAP,
    '用例前提：6 条满额记录的证据总量必须超过上限',
  );
});

test('保留态总量上限：基线不变、增量只追加空表也会按物化整份计预算', () => {
  const unit: CalibrationUnit = { score: 0.1, adverse: 0 };
  const bigClass = new Array<CalibrationUnit>(PER_CLASS_CAP).fill(unit);
  const table = {
    READ_ONLY: bigClass,
    STATE_MUTATING: bigClass,
    PRIVILEGED_ACTUATE: bigClass,
  };
  const records: AatRecord[] = [fullUnitsRecord('retain-base', table, 'retain-base')];
  // 每份 delta 的 merged 都等于基线（196608 槽位），40 份后保留态 > 8e6。
  for (let index = 0; index < 40; index += 1) {
    records.push(
      deltaUnitsRecord(`retain-delta-${String(index)}`, 'retain-base', {}, `retain-delta-${String(index)}`),
    );
  }
  const verdict = ConformalAatVerifier.verify(records);
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.problems.some(
      (problem) => problem.code === 'CONFORMAL_UNITS_INVALID' && problem.detail.includes('retained units'),
    ),
    JSON.stringify(verdict.problems),
  );
});

test('保留态总量上限：增量先耗预算后，再进一条 full 记录也按整份计预算（full 路径）', () => {
  const unit: CalibrationUnit = { score: 0.1, adverse: 0 };
  const bigClass = new Array<CalibrationUnit>(PER_CLASS_CAP).fill(unit);
  const bigTable = {
    READ_ONLY: bigClass,
    STATE_MUTATING: bigClass,
    PRIVILEGED_ACTUATE: bigClass,
  };
  const records: AatRecord[] = [fullUnitsRecord('full-retain-base', bigTable, 'full-retain-base')];
  // 39 份空增量把保留态推到 40×196608 = 7,864,320（未越 8e6）。
  for (let index = 0; index < 39; index += 1) {
    records.push(
      deltaUnitsRecord(
        `full-retain-delta-${String(index)}`,
        'full-retain-base',
        {},
        `full-retain-delta-${String(index)}`,
      ),
    );
  }
  // 再进一条满额 full：证据总量 393216 仍在上限内，保留态 8,060,928 越界。
  records.push(fullUnitsRecord('full-retain-overflow', bigTable, 'full-retain-overflow'));
  const verdict = ConformalAatVerifier.verify(records);
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.problems.some(
      (problem) => problem.code === 'CONFORMAL_UNITS_INVALID' && problem.detail.includes('retained units'),
    ),
    JSON.stringify(verdict.problems),
  );
});

test('delta 追加总量越界：基线后追加满额增量超过证据总量上限', () => {
  const unit: CalibrationUnit = { score: 0.1, adverse: 0 };
  const bigClass = new Array<CalibrationUnit>(PER_CLASS_CAP).fill(unit);
  const bigTable = {
    READ_ONLY: bigClass,
    STATE_MUTATING: bigClass,
    PRIVILEGED_ACTUATE: bigClass,
  };
  const records: AatRecord[] = [];
  // 5 条满额 full = 983040（仍在 1e6 内）。
  for (let index = 0; index < 5; index += 1) {
    records.push(fullUnitsRecord(`delta-big-${String(index)}`, bigTable, `delta-big-${String(index)}`));
  }
  // 空基线给 delta 当归宿，再追加满额三表 ⇒ added=196608，累计越过 1e6。
  records.push(fullUnitsRecord('delta-empty-base', unitsTable(), 'delta-empty-base'));
  records.push(deltaUnitsRecord('delta-overflow', 'delta-empty-base', bigTable, 'delta-overflow'));
  const verdict = ConformalAatVerifier.verify(records);
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.problems.some(
      (problem) => problem.code === 'CONFORMAL_UNITS_INVALID' && problem.detail.includes('total units'),
    ),
    JSON.stringify(verdict.problems),
  );
});

test('快照数值范围：threshold 越界 / min_calibration 小于 1 都被拒（fail-closed）', () => {
  const { snapshot } = validTriple();
  const detail = snapshot.actionDetail;
  const withThreshold = (threshold: number): AatRecord =>
    recordOf({ ...detail, threshold }, 'lifecycle', 'snapshot-threshold');
  const thresholdVerdict = ConformalAatVerifier.verify([withThreshold(1.5)]);
  assert.ok(
    thresholdVerdict.problems.some(
      (problem) => problem.code === 'CONFORMAL_FIELD_INVALID' && problem.detail.includes('threshold'),
    ),
    JSON.stringify(thresholdVerdict.problems),
  );

  const withMinCalibration = (minCalibration: number): AatRecord =>
    recordOf({ ...detail, min_calibration: minCalibration }, 'lifecycle', 'snapshot-min');
  const minVerdict = ConformalAatVerifier.verify([withMinCalibration(0)]);
  assert.ok(
    minVerdict.problems.some(
      (problem) => problem.code === 'CONFORMAL_FIELD_INVALID' && problem.detail.includes('min_calibration'),
    ),
    JSON.stringify(minVerdict.problems),
  );
});

test('决策风险特征：risk_features.tool_name 与决策 tool_name 不符 ⇒ 风险分不符', () => {
  const { units, snapshot, decision } = validTriple();
  const detail = decision.actionDetail;
  const conformal = detail['conformal'] as Record<string, unknown>;
  const tampered = recordOf(
    {
      ...detail,
      tool_name: 'other_tool',
      conformal: {
        ...conformal,
        risk_features: { ...(conformal['risk_features'] as Record<string, unknown>), tool_name: 'read_file' },
      },
    },
    'decision',
    'decision-tool-mismatch',
  );
  const verdict = ConformalAatVerifier.verify([units, snapshot, tampered]);
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.problems.some(
      (problem) => problem.code === 'CONFORMAL_RISK_SCORE_MISMATCH' && problem.detail.includes('tool_name'),
    ),
    JSON.stringify(verdict.problems),
  );
});

test('口径前提：校准类序与单类上限常量未被用例假设写死错位', () => {
  assert.deepEqual([...CALIBRATION_CLASSES], ['READ_ONLY', 'STATE_MUTATING', 'PRIVILEGED_ACTUATE']);
  assert.equal(CALIBRATION_CLASSES.length * PER_CLASS_CAP >= TOTAL_CAP, false);
});
