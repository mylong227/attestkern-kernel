import type { TemporalFactCard } from "../temporalFactCard.ts";

/** 一条图召回命中：命中事实 id、图得分（0..1）与事实卡。 */
export interface TemporalFactHit {
  /** 命中事实 id。 */
  readonly factId: string;
  /** 图得分：query token 与 s/p/o 的加权重合度（0..1，确定性公式）。 */
  readonly score: number;
  /** 命中事实的卡（含时间有效性，供调用方诊断）。 */
  readonly card: TemporalFactCard;
}
