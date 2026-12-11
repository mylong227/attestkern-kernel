import type { ToolEffectClass } from '../../../contracts/ports/security/contextTaint/toolEffectClass.ts';

/** 解析后的快照元数据。 */
export interface SnapshotMeta {
  readonly recordId: string;
  readonly snapshotId: string;
  readonly effectClass: ToolEffectClass;
  readonly alpha: number;
  readonly minCalibration: number;
  readonly digest: string;
  readonly globalDigest: string;
  readonly threshold: number;
  readonly unitCount: number;
}
