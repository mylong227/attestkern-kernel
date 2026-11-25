import type { Candidate } from "../../../contracts/ports/runtime/evolution.ts";

/** 可验证奖励：候选 → 0..1。1 表示「绿」（编译/测试通过），0 表示失败。 */
export type VerifiableRewardFn = (candidate: Candidate) => Promise<number>;
