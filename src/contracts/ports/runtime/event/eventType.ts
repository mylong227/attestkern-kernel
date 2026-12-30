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
  | 'turn_verification'
  /**
   * 模型调用用量（#S29 / live 跑分成本计量）：payload 为
   * `{ usage, model?, context?, requestHash? }`。`requestHash` 是本步首个请求的 prompt
   * 稳定哈希（R10/D1），供「回滚到检查点后下一次请求与当时那次等价」的机检判据直接读。
   */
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
   * approval / delegation / heartbeat / tombstone / calibration_snapshot。
   */
  | 'audit'
  /**
   * 校准单元 sidecar（M47）：payload 为 `CalibrationUnitsEvidence`（full/delta）。
   * 单元本体不放进审计链——链只留摘要/阈值/计数，避免每回合链重放被大数组拖慢；
   * AAT 导出时投影为 lifecycle 记录，离线复核器按 base 引用还原完整单元。
   */
  | 'calibration_units'
  /**
   * 回合挂起（R1 一等 interrupt/resume，2026-12）：回合因等待外部裁决
   * （审批 / 向人提问 / 沙箱提权）而暂停时追加。payload 为
   * `{ pendingRequests: PendingRequest[], reason }`。不参与 tool_call/tool_result 配对
   * （挂起的 tool_call 由 resume 通道闭环，不是悬空）；不投影进模型上下文。
   */
  | 'turn_interrupted'
  /**
   * 回合恢复（R1）：宿主注入 `ResumeCommand` 后追加。payload 为
   * `{ requestId, action, overrideApplied? }`。审计上把恢复动作钉进事件流；
   * 不参与 tool_call/tool_result 配对，不投影进模型上下文。
   */
  | 'turn_resumed'
  | 'effect';
