
/**
 * LoopGuard（Agent Loop V2 失控检测，面向 OpenHands StuckDetector + agent-loop-guard
 * 品类思想，无第三方依赖）。
 *
 * 设计要点：
 *  - 「检测后注入纠偏，而非直接杀」（Varpulis additionalContext 模式）：首次触发只产
 *    nudge（纠偏 user 消息），同一检测器连续触发达上限才升级 abort——避免误杀长任务。
 *  - 参数规范化（LoopBuster 思想）：uuid/timestamp/hash/长随机串掩码后再比较，
 *    防止「同意图不同易变字段」漏检。
 *  - **结果指纹**（2026-10-19）：只看调用签名会漏掉长会话最常见的一种浪费——同一份内容
 *    被反复取回（同一文件 `read_file` 34 次、同一目录 `list_dir` 15 次）。这类重复既不连续、
 *    也不构成短周期，必须按结果内容去重才能发现。
 *  - 只观察、不执行：Guard 是纯决策器，产出结构化决策，由 TurnRunner 决定干预。
 */

/** 失控检测类型。 */
export type LoopViolationKind =
  | 'failure-streak'
  | 'exact-repeat'
  | 'cycle'
  | 'wall-clock'
  | 'soft-deadline'
  | 'redundant-result'
  | 'edit-oscillation'
  | 'edit-thrash';
