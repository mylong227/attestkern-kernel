import type { Candidate } from "../../../contracts/ports/runtime/evolution.ts";

/** 基准函数：候选 → 0..1 得分。 */
export type BenchmarkFn = (candidate: Candidate) => number | Promise<number>;
