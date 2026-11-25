import type { CapFlowAssessInput } from "./capFlowAssessInput.ts";
import type { CapFlowDecision } from "./capFlowDecision.ts";
import type { CapFlowInstructionInput } from "./capFlowInstructionInput.ts";

/**
 * CapFlow 评估端口：执行前查询「当前来源能力集 × 该工具」的策略裁决；执行成功后回授观察。
 *
 * 实现纪律（见 kernel/security/capflowPolicy.ts / capabilityLedger.ts）：
 * - 评估必须**纯同步只读**（在一切 await 门禁之前）；
 * - observe 只增不减（能力跨回合累积——会话事实源）；
 * - 策略裁决抛错时执行器拒绝该次调用并记录原因。
 */
export interface CapFlowPort {
  /** 执行前评估。 */
  assess(input: CapFlowAssessInput): CapFlowDecision;
  /** 工具执行成功后回授（按来源信任级授能力）。 */
  observe(toolName: string): void;
  /**
   * 注入面回授（M68，可选）：检索供给（M60）向上下文注入片段时授予
   * `injected-untrusted` 能力——独立于工具执行来源。可选方法：不支持注入面
   * 观测的既有第三方实现可省略（行为退化为 v1 只按工具来源授能力）。
   */
  observeInjection?(): void;
  /**
   * 指令信道完整性评估（M103，可选，Multi-CaMeL `instruction-channel integrity`
   * verbatim 可判子集）：对**进程内派生型工具调用**（M108 起 = IN_PROCESS_DERIVED_
   * TOOL_NAMES 四入口——subagent/run_workflow/run_goal/run_plan）的指令信道文本
   * （task/goal/spec 步骤 prompts，逐条）检测是否携带本会话工具输出的 verbatim 片段
   * （boundary laundering）。enforce 档命中 ⇒ `blocked:true` 决策；shadow 档留证放行；
   * off / 无不可信能力 ⇒ 放行。可选方法：既有第三方实现可省略（派生调用不做 CFI
   * 检查，行为不变）。
   */
  assessInstructionChannel?(input: CapFlowInstructionInput): CapFlowDecision;
  /**
   * 委托边继承标记（M105，可选，跨代理 provenance 保持）：进程内派生调用（M108 起
   * 四入口）在 CapFlow 层放行时调用——若当前会话携带任一不可信能力，台账授予
   * `inherited-untrusted`（信任标签随委托链保持而非逐代理重置）。与
   * {@link assessInstructionChannel} 各自独立可选（review-r16 P2-1：只实现其一不得
   * 静默丢另一个）。后续门禁再拒时标记仍生效——污点单调只增（M100 同向），被拒委托
   * 无子会话，标记只收敛本会话后续动作的规则面（保守有据）。可选方法：既有第三方
   * 实现可省略（继承标记维度缺席，行为退化为 M100 时的能力传播面）。
   */
  observeInherited?(): void;
}
