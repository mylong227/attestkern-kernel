
/** 指令信道完整性评估入参（M103；M106 增继承源）。 */
export interface CapFlowInstructionInput {
  /** 派生型调用的一条指令信道原文（task/goal/步骤 prompt——执行器逐条传入）。 */
  readonly task: string;
  /** 本回合工具输出原文列表（调用方截取最近 N 条；空 = 无从泄漏）。 */
  readonly recentOutputs: readonly string[];
  /**
   * 继承指令信道原文（M106，可选）：委托边显式携带的父代指令信道文本——**仅当台账
   * 携带 `inherited-untrusted`** 时并入洗白源（信任方向：顶层 user 是可信主 voices 永不
   * 入源；继承标记 = 「本会话指令信道来自父代合成」的机器可判证据）。可选：第三方实现
   * 可忽略。覆盖面（M108 起）：subagent/run_workflow/run_goal 三边 CFI+stamp+继承源
   * 三面在位；run_plan 无逐调用文本仅 stamp（继承源经 WorkflowRunner 覆盖）；
   * run_workflow resume 续跑档 prompts 在存档内不在本次实参——CFI 盲区已登记
   * （review-r17 P2-1）；delegate 外部 worker 豁免。
   */
  readonly inheritedSources?: readonly string[];
}
