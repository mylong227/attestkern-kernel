import type { CodeCandidate } from "../../../contracts/ports/runtime/evolution/codeCandidate.ts";
import type { RlvrSampleContext } from "../../../contracts/ports/runtime/evolution/rlvrSampleContext.ts";

/** 采样器：对给定 prompt 产出第 index 个候选（返回 undefined = 采样池耗尽）。 */
export interface RlvrSampler {
  /**
   * 产出第 index 个候选；返回 undefined = 采样池耗尽（停止本轮）。
   * 允许返回 Promise（模型后端异步生成代码候选），`RlvrLoop.run` 会 await。
   * @param prompt 任务 prompt
   * @param index 候选序号
   * @param context 采样上下文（工况来源；实现应写进产物的 `meta`）
   */
  sample(
    prompt: string,
    index: number,
    context?: RlvrSampleContext,
  ): CodeCandidate | undefined | Promise<CodeCandidate | undefined>;
}
