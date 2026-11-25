/**
 * 共形放行证据契约（M47）：`CalibratedApprovalPort` 与执行层之间的**窄通道**。
 *
 * 为什么需要独立证据通道：`ApprovalPort.decide` 只返回 `allow | deny`，执行层看不到
 * 「这声 allow 是策略放行还是统计放行」。放行装饰器把证据按 `(sessionId, toolCallId)`
 * 暂存，执行器在门禁返回后**取走即删**，再写进 AAT 决策记录与校准快照。
 *
 * 证据只在「确实发生共形放行」时存在；未启用 / 校准不足 / 超阈一律不产生证据。
 */
export type { ConformalDecisionEvidence } from "./conformalEvidence/conformalDecisionEvidence.ts";

export type { ConformalEvidenceSource } from "./conformalEvidence/conformalEvidenceSource.ts";
