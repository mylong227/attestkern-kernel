
/**
 * Agent Audit Trail（AAT）导出形状（IETF draft-sharif-agent-audit-trail-09 的可实现子集）。
 *
 * 本文件只定义**导出/复核**所需的数据形状；内核内部仍以 `audit` 事件为事实源。
 * 诚实边界：AAT 草案是个人稿、未获 IETF 背书；本实现覆盖
 * `record_phase` / `decision` / `principal` / 链式哈希 / 会话关闭，**不覆盖**
 * tombstone 内容擦除、后量子签名、硬件证明与闭源模型的决策可复现。
 */

/** AAT 动作类型（草案 action type registry 的子集）。 */
export type AatActionType =
  | 'tool_call'
  | 'tool_response'
  | 'decision'
  | 'delegation'
  | 'escalation'
  | 'error'
  | 'lifecycle';
