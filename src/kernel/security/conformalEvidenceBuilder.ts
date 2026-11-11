/**
 * 共形证据摘要/快照 id 的唯一实现（M47）。
 *
 * 为什么单独成类：`AutonomyCalibrator` 的类摘要、放行端口的快照 id、离线复核器的
 * 重算必须**逐位同一**。三处各写一次 `SHA-256(JCS(...))` 就是三份手写；收敛到这里，
 * 改口径只改一处（与 `EnvelopeSignature` / `Shape` 同一纪律）。
 */
import { createHash } from 'node:crypto';
import type { CalibrationUnit } from '../../contracts/ports/security/calibrationUnit.ts';
import type { ToolEffectClass } from '../../contracts/ports/security/contextTaint.ts';
import { Jcs } from '../receipts/jcs.ts';

/** 快照 id 的输入形状（字段顺序由 JCS 规范化，与书写顺序无关）。 */
export interface ConformalSnapshotInput {
  readonly effectClass: ToolEffectClass;
  readonly alpha: number;
  readonly minCalibration: number;
  readonly units: readonly CalibrationUnit[];
  /** M45 全类合并摘要（纳入快照 id：全类集合变化时不得复用旧快照）。 */
  readonly globalDigest: string;
}

/** 共形证据摘要工具（纯静态、无状态）。 */
export class ConformalEvidenceBuilder {
  private constructor() {}

  /**
   * 校准单元摘要：`SHA-256(JCS(units))`；空集返回 64 个 `0`（与 M45 口径一致）。
   *
   * 单类快照与全类合并摘要共用本方法（合并集合按固定类序拼接），
   * 因此 `classDigest` 与 `snapshot().digest` 不会各写一套。
   * @param units 校准单元（顺序敏感：吸收序）。
   * @returns 小写十六进制摘要。
   */
  public static unitsDigest(units: readonly CalibrationUnit[]): string {
    if (units.length === 0) return '0'.repeat(64);
    return createHash('sha256').update(Jcs.serialize(units), 'utf8').digest('hex');
  }

  /**
   * 快照 id：`SHA-256(JCS({effectClass, alpha, minCalibration, units, globalDigest}))`。
   *
   * `globalDigest` 必须进 id：同一效果类单元未变、但其他效果类吸收了新单元时，
   * 全类摘要已经变化；若沿用旧 id，决策的 `calibrationDigest` 会与旧快照不一致。
   * @param input 快照输入。
   * @returns 小写十六进制摘要。
   */
  public static snapshotId(input: ConformalSnapshotInput): string {
    return createHash('sha256')
      .update(
        Jcs.serialize({
          effectClass: input.effectClass,
          alpha: input.alpha,
          minCalibration: input.minCalibration,
          units: input.units,
          globalDigest: input.globalDigest,
        }),
        'utf8',
      )
      .digest('hex');
  }
}
