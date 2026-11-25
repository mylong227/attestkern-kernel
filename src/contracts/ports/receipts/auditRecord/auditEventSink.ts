import type { SessionEvent } from "../../runtime/event/sessionEvent.ts";
import type { AuditEventPayload } from "./auditEventPayload.ts";

/**
 * 审计事件汇（窄接口）：`AuditRecorder` 只依赖这两个动作，不反向依赖 core。
 *
 * `SessionRecorder` 结构上满足本接口；测试可用内存实现。
 */
export interface AuditEventSink {
  /** 会话全部事件（用于构造期逐条复核既有审计链）。 */
  allEvents(): readonly SessionEvent[];
  /** 追加一条审计事件（同步落日志 + 广播）。 */
  audit(payload: AuditEventPayload): SessionEvent;
}
