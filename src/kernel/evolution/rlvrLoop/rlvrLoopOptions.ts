import type { CodeCandidate } from "../../../contracts/ports/runtime/evolution/codeCandidate.ts";
import type { ReplayBuffer } from "../../../contracts/ports/runtime/evolution/replayBuffer.ts";
import type { RlvrSampler } from "./rlvrSampler.ts";

/** RLVR 循环选项。 */
export interface RlvrLoopOptions {
  /** 采样器。 */
  readonly sampler: RlvrSampler;
  /** 可验证奖励（候选 → 0..1）。 */
  readonly reward: (candidate: CodeCandidate) => Promise<number>;
  /** 回放缓冲。 */
  readonly buffer: ReplayBuffer;
  /** 每 prompt 采样数（默认 8）。 */
  readonly samplesPerPrompt?: number | undefined;
  /** 最低保留阈值（默认 0：仅保留 reward>0 的绿样本；>0 时取 r≥阈值）。 */
  readonly minReward?: number | undefined;
}
