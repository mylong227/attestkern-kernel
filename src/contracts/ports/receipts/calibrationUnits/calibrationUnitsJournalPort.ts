import type { CalibrationUnitsByClass } from './calibrationUnitsByClass.ts';
import type { CalibrationUnitsEvidence } from './calibrationUnitsEvidence.ts';

/**
 * 校准单元增量规划端口（阶段4-d-7，ADR-007）。
 *
 * 台账是有状态服务（按会话记忆上一版单元），由组合根构造并注入；core 只认端口，
 * 不现场 `new` 具体实现。缺省 undefined = 校准增量关闭，调用方退回全量快照
 * （与「无基线」同语义，零行为变更）。
 */
export interface CalibrationUnitsJournalPort {
  /**
   * 规划本次快照的 units 事件载荷（不改变状态）。
   * @param sessionId 会话 id。
   * @param snapshotId 本次快照 id。
   * @param unitsByClass 本次三类单元。
   * @returns 全量或增量载荷。
   */
  plan(
    sessionId: string,
    snapshotId: string,
    unitsByClass: CalibrationUnitsByClass,
  ): CalibrationUnitsEvidence;
  /**
   * 提交本次快照状态（调用方写事件成功后调用）。
   * @param sessionId 会话 id。
   * @param snapshotId 本次快照 id。
   * @param unitsByClass 本次三类单元。
   */
  commit(
    sessionId: string,
    snapshotId: string,
    unitsByClass: CalibrationUnitsByClass,
  ): void;
  /**
   * 会话是否有基线。
   * @param sessionId 会话 id。
   * @returns 有基线为 true。
   */
  hasBaseline(sessionId: string): boolean;
}
