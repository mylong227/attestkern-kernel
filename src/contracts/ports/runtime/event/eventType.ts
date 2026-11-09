/** 会话事件类型（append-only 日志的事件分类）。 */
export type EventType =
  | 'user'
  | 'assistant'
  | 'reasoning'
  | 'tool_call'
  | 'tool_result'
  | 'system'
  | 'todo'
  | 'plan'
  | 'question'
  /** 回合级变更（#M5）：本回合写类工具造成的 unified diff，回合结束时广播一次。 */
  | 'turn_diff'
  /** 模型调用用量（#S29 / live 跑分成本计量）：payload 为 { usage }。 */
  | 'model'
  /**
   * 检查点回滚墓碑（2026-11-03，盘点 BLOCKER 修复）：payload 为
   * { callId, label, eventCount, ok, note }。回滚允许把事件流**截断**到快照
   * （这是「时间旅行」的语义），但「发生过回滚」必须以本事件追加在新链尾——
   * 审计流没有看不见的步骤。不参与 tool_call/tool_result 配对。
   */
  | 'rollback'
  /** 会话元数据（仅新会话首条）：payload 为 { workspace }，供按项目收纳/检索会话。不进模型上下文。 */
  | 'session_meta'
  /**
   * 审计记录（AAT / Rule Provenance，2026-11-09）：payload 为
   * `{ record, prevHash, hash }`，由 `AuditRecorder` 追加式落链；不投影进模型上下文、
   * 不进检索索引，只供审计导出/复核。`record.kind` 区分 policy_snapshot / decision /
   * approval / delegation / heartbeat / tombstone。
   */
  | 'audit';
