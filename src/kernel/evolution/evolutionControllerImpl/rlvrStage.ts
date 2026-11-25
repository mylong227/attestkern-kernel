import type { Candidate } from "../../../contracts/ports/runtime/evolution.ts";
import type { RlvrLoopPort } from "../../../contracts/ports/runtime/evolution/rlvrLoopPort.ts";

/** RLVR 阶段配置（U4 升格）：每个过门禁的候选再跑一轮 sample-filter-replay。 */
export interface RlvrStage {
  /** RLVR 主循环（采样→可验证奖励打分→绿样本进回放缓冲）。 */
  readonly loop: RlvrLoopPort;
  /**
   * 从进化候选抽取 RLVR prompt（如「为这个技能生成一段实现代码」）。
   * 返回 undefined = 跳过该候选的 RLVR 阶段（直接按门禁结果晋升）。
   */
  readonly promptFor: (candidate: Candidate) => string | undefined;
  /**
   * **历史失败原因供给器**（E3+ 提案回填）：返回最近若干条失败原因，随采样上下文进入 prompt。
   *
   * 数据来源是既有的失败模式挖掘器 / replay buffer（不新造通道）；缺省 = 不回填（行为与既有版本一致）。
   * 取数失败按"无回填"处理（回填是增益项，不得让它的故障阻断进化主流程）。
   */
  readonly failureHints?: (() => readonly string[]) | undefined;
}
