import type { RetrievalGateProblemCode } from './retrievalGateProblemCode.ts';

/** 单条候选的闸门裁决：keep=true 才进入情境化/融合/注入。 */
export interface RetrievalGateVerdict {
  readonly id: string;
  readonly keep: boolean;
  readonly codes: readonly RetrievalGateProblemCode[];
  /** 注入扫描得分（命中数；未扫描为 0）。 */
  readonly injectionScore: number;
}
