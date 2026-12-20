import type { ApprovalRequest } from '../runtime/approval/approvalRequest.ts';
import type { RiskFeatures } from './toolIntent.ts';

/**
 * 工具风险评分端口（阶段4-d-6-b，ADR-007 第 3 类）：共形校准的特征面。
 *
 * 实现读权重文件（fs）+ 计算模型摘要（crypto），由组合根装配；core 只认本端口。
 * 语义边界不变：分数只覆盖「工具类别 × 参数形状」，不含污点级/委托深度等会话态特征。
 */
export interface RiskScoringPort {
  /**
   * 打一次审批请求的确定性风险分（[0,1]，夹取；同输入同输出）。
   * @param request 审批请求（工具名 + 目标 + 参数）。
   * @returns 共形分数。
   */
  score(request: ApprovalRequest): number;

  /**
   * 从审批请求提取风险特征（AAT 保存这组输入，离线可重算分数）。
   * @param request 审批请求（工具名 + 参数）。
   * @returns 特征向量。
   */
  featuresOf(request: ApprovalRequest): RiskFeatures;

  /**
   * 风险权重模型摘要：`SHA-256(JCS(weights))`（离线复核比对口径）。
   * @returns 小写十六进制摘要。
   */
  modelDigest(): string;
}
