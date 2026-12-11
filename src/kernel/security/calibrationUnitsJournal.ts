/**
 * 校准单元 sidecar 的增量规划器（M47）。
 *
 * 职责单一：给定「本次快照的三类单元」与「本会话上一次写入的单元」，决定本次写
 * **全量**还是**按类增量**。首个快照写全量；后续若每类当前单元都是上一版的前缀
 * （只追加、无淘汰），只写追加的尾部——总存储 O(基线 + 观测数)，而不是
 * O(放行次数 × 单元数)。
 *
 * 跨会话：校准器是进程级共享的；本会话看到的 `unitsByClass` 已包含其他会话的追加。
 * 只要当前单元仍是上一版的前缀，增量就能覆盖这些变化；一旦发生 FIFO 淘汰/重置，
 * 前缀检查失败，退回全量快照。
 *
 * 并发：同一会话一批工具可能并行，但 `plan`/`commit` 是同步方法，调用方在
 * `recordDecision` 的无 await 区内完成，不会交错。
 */
import type { CalibrationUnitsByClass } from '../../contracts/ports/receipts/calibrationUnits/calibrationUnitsByClass.ts';
import type { CalibrationUnitsEvidence } from '../../contracts/ports/receipts/calibrationUnits/calibrationUnitsEvidence.ts';
import type { CalibrationUnit } from '../../contracts/ports/security/calibrationUnit.ts';
import type { ToolEffectClass } from '../../contracts/ports/security/contextTaint/toolEffectClass.ts';
import { CALIBRATION_CLASSES } from './autonomyCalibrator.ts';
import type { JournalState } from "./calibrationUnitsJournal/journalState.ts";

/** 校准单元增量规划器（有状态：按会话记忆上一版单元）。 */
export class CalibrationUnitsJournal {
  /** 会话 → 最后一次快照状态（快照不可变，保存只读引用）。 */
  private readonly last = new Map<string, JournalState>();

  /**
   * 规划本次快照的 units 事件载荷（不改变状态；调用方写事件成功后再 `commit`）。
   * @param sessionId 会话 id。
   * @param snapshotId 本次快照 id。
   * @param unitsByClass 本次三类单元。
   * @returns 全量或增量载荷。
   */
  public plan(
    sessionId: string,
    snapshotId: string,
    unitsByClass: CalibrationUnitsByClass,
  ): CalibrationUnitsEvidence {
    const previous = this.last.get(sessionId);
    if (previous === undefined) {
      return { snapshotId, baseSnapshotId: null, mode: 'full', unitsByClass };
    }
    const appendedByClass: Partial<Record<ToolEffectClass, readonly CalibrationUnit[]>> = {};
    for (const effectClass of CALIBRATION_CLASSES) {
      const before = previous.unitsByClass[effectClass];
      const after = unitsByClass[effectClass];
      if (!CalibrationUnitsJournal.isPrefix(before, after)) {
        // 淘汰/重置/跨类重排：增量无法表达，退回全量。
        return { snapshotId, baseSnapshotId: null, mode: 'full', unitsByClass };
      }
      if (after.length > before.length) {
        appendedByClass[effectClass] = after.slice(before.length);
      }
    }
    return {
      snapshotId,
      baseSnapshotId: previous.snapshotId,
      mode: 'delta',
      appendedByClass,
    };
  }

  /**
   * 提交本次快照状态（事件写入成功后调用）。
   * @param sessionId 会话 id。
   * @param snapshotId 本次快照 id。
   * @param unitsByClass 本次三类单元。
   * @returns 无返回值。
   */
  public commit(
    sessionId: string,
    snapshotId: string,
    unitsByClass: CalibrationUnitsByClass,
  ): void {
    this.last.set(sessionId, { snapshotId, unitsByClass });
  }

  /**
   * 某会话是否已有基线（测试/诊断用）。
   * @param sessionId 会话 id。
   * @returns 有基线为 true。
   */
  public hasBaseline(sessionId: string): boolean {
    return this.last.has(sessionId);
  }

  /**
   * `before` 是否为 `after` 的前缀（逐单元比较 score/adverse）。
   * @param before 上一版单元。
   * @param after 当前单元。
   * @returns 是前缀为 true。
   */
  private static isPrefix(
    before: readonly CalibrationUnit[],
    after: readonly CalibrationUnit[],
  ): boolean {
    if (before.length > after.length) return false;
    for (let index = 0; index < before.length; index += 1) {
      const left = before[index]!;
      const right = after[index]!;
      if (left.score !== right.score || left.adverse !== right.adverse) return false;
    }
    return true;
  }
}
