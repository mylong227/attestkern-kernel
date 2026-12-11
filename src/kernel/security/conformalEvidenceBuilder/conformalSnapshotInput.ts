import type { CalibrationUnit } from "../../../contracts/ports/security/calibrationUnit.ts";
import type { ToolEffectClass } from '../../../contracts/ports/security/contextTaint/toolEffectClass.ts';

/** 快照 id 的输入形状（字段顺序由 JCS 规范化，与书写顺序无关）。 */
export interface ConformalSnapshotInput {
  readonly effectClass: ToolEffectClass;
  readonly alpha: number;
  readonly minCalibration: number;
  readonly units: readonly CalibrationUnit[];
  /** M45 全类合并摘要（纳入快照 id：全类集合变化时不得复用旧快照）。 */
  readonly globalDigest: string;
}
