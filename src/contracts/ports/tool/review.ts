/**
 * 独立审查端口（VER-01，2026-10-20）。
 *
 * 关键约束：reviewer 只接收 **diff + 任务目标 + 测试结果**，不接收父会话历史。
 * 这不是“再问模型一遍”，而是换一个干净上下文、换一个目标（找缺陷）的独立检查。
 */

/** 审查严重度。 */
export const REVIEW_SEVERITIES = ['blocker', 'major', 'minor', 'nit'] as const;
export type { ReviewSeverity } from "./review/reviewSeverity.ts";

export type { ReviewFinding } from "./review/reviewFinding.ts";
export type { ReviewPort } from "./review/reviewPort.ts";
export type { ReviewReport } from "./review/reviewReport.ts";
export type { ReviewRequest } from "./review/reviewRequest.ts";
