import type { Candidate } from "../candidate.ts";

/**
 * 档案条目：入档候选 + 其工况桶 + 冻结状态。
 *
 * 档案是「待裁决对象」的保留层（MAP-Elites 思想）：按工况桶保留精英，
 * **冻结不删除**（负结果留档，防「评估集偏差判死好变异」），同工况复现时复活。
 */
export interface ArchivedCandidate {
  /** 入档候选。 */
  readonly candidate: Candidate;
  /** 工况桶键（语义由调用方声明；本端口只做分桶容器）。 */
  readonly bucketKey: string;
  /** 精英得分（桶内排序依据，0..1 或任意可比标量）。 */
  readonly score: number;
  /** 冻结原因；`undefined` = 未冻结。 */
  readonly frozenReason?: string | undefined;
  /** 入档序号（同分时保证确定性排序）。 */
  readonly seq: number;
}
