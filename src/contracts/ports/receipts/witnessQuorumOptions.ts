import type { WitnessProfile } from './witnessProfile.ts';

/** 见证 quorum 策略：quorum 与容错目标必须共同满足 2k-n>f。 */
export interface WitnessQuorumOptions {
  /** 升级 witnessed 所需的不同有效见证者数（k）。 */
  readonly quorum?: number | undefined;
  /** 需容忍的不诚实见证者数（f）。 */
  readonly faulty?: number | undefined;
  /** 是否已有独立时间锚（无 quorum 时最高只到 anchored）。 */
  readonly anchored?: boolean | undefined;
  /** 默认档位（缺省 strict）：缺外部时间锚时 witnessed 封顶为 anchored。 */
  readonly profile?: WitnessProfile | undefined;
  /** 必须出现在每个有效 quorum 中的镜像见证者 id（可选）。 */
  readonly mirrorWitnessId?: string | undefined;
  /** 与可信检查点对账的最小已提交条数（可选；低于即按尾截断拒绝升级）。 */
  readonly expectedCommittedCount?: number | undefined;
}
