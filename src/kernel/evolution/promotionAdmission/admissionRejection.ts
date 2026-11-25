import type { Candidate } from "../../../contracts/ports/runtime/evolution.ts";

/** 准入层剔除记录（审计用：哪一级闸、依据是什么）。 */
export interface AdmissionRejection {
  /** 被剔除的候选。 */
  readonly candidate: Candidate;
  /** 剔除闸位：diversity = 指纹配额（Echo 副本）；annealing = 退火接受。 */
  readonly stage: 'diversity' | 'annealing';
  /** 人类可读依据（阈值 / 温度 / 概率 / 指纹）。 */
  readonly detail: string;
}
