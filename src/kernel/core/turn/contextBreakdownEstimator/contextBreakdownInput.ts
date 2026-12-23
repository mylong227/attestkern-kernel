import type { ModelMessage } from "../../../../contracts/ports/model/model.ts";
import type { ModelToolSpec } from "../../../../contracts/ports/model/model.ts";

/** 估算输入。 */
export interface ContextBreakdownInput {
  /** 已组装的模型消息（真实送出或从事件日志投影所得）。 */
  readonly messages: readonly ModelMessage[];
  /** 本轮可见的工具定义（直载 ∪ 已发现）。 */
  readonly tools: readonly ModelToolSpec[];
  /** messages 前 N 条 system 属基础常驻片段（系统提示词），其余 system 归「其他」或「技能」。 */
  readonly baseFragmentCount: number;
  /** 上下文窗口总 token 数（denominator 用）。 */
  readonly windowTokens: number;
}
