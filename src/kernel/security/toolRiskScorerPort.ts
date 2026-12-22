import type { ApprovalRequest } from '../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { RiskScoringPort } from '../../contracts/ports/security/riskScoringPort.ts';
import type { RiskFeatures } from '../../contracts/ports/security/toolIntent.ts';
import { toolRiskScorer } from './toolRiskScorer.ts';

/**
 * 风险评分端口实现（阶段4-d-6-b，ADR-007 第 3 类）：与离线复核共用同一个评分实例。
 *
 * 权重单例（模块级只读一次）与模型摘要口径保持不变——分数与 `riskModelDigest`
 * 必须与 AAT 离线复核逐位同一。
 */
export class ToolRiskScorerPort implements RiskScoringPort {
  /** {@inheritdoc RiskScoringPort.score} */
  public score(request: ApprovalRequest): number {
    return toolRiskScorer.score(request);
  }

  /** {@inheritdoc RiskScoringPort.featuresOf} */
  public featuresOf(request: ApprovalRequest): RiskFeatures {
    return toolRiskScorer.featuresOf(request);
  }

  /** {@inheritdoc RiskScoringPort.modelDigest} */
  public modelDigest(): string {
    return toolRiskScorer.modelDigest();
  }
}
