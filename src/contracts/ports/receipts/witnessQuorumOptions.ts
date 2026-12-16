/** 见证 quorum 策略：quorum 与容错目标必须共同满足 2k-n>f。 */
export interface WitnessQuorumOptions {
  /** 升级 witnessed 所需的不同有效见证者数（k）。 */
  readonly quorum?: number | undefined;
  /** 需容忍的不诚实见证者数（f）。 */
  readonly faulty?: number | undefined;
  /** 是否已有独立时间锚（无 quorum 时最高只到 anchored）。 */
  readonly anchored?: boolean | undefined;
}
