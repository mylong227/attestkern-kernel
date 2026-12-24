/**
 * 工具调用风险打分器（M45 校准自主性的特征面，固定权重、确定性）。
 *
 * ## 特征集（全部来自审批请求本身，可审计、可离线重算）
 *
 * - **意图类别权重**：`ToolIntentPolicy.classify` 的 kind（read/write/exec/network/…）——
 *   同一工具不同参数同权重（意图打分不做命令字符串黑白名单，与 ToolIntentPolicy 同口径）；
 * - **意图风险级加数**：low/medium/high；
 * - **写类加数**：`MUTATING_TOOL_NAMES`（会改工作区/持久状态）；
 * - **参数广度**：参数键数（归一化）——批量/复杂调用略高风险。
 *
 * 权重全部来自 `defaults/kernel/riskScorer.json`（改数据不改代码）。
 *
 * ## 诚实边界
 *
 * 分数只覆盖「工具类别 × 参数形状」——**不含**污点级/委托深度等会话态特征：那些维度
 * 由各自的绝对门禁（CTA / 委托链 / provenance）在执行前独立拦截，不进统计放权面。
 * 分数不是「危险概率」，只是共形校准的**共形分数**——保证来自校准集与可交换性，
 * 不来自分数本身的语义。
 */

import { createHash } from 'node:crypto';
import { builtinDefaults } from '../util/api/defaults.ts';
import type { ApprovalRequest } from '../../contracts/ports/runtime/approval/approvalRequest.ts';
import type {
RiskFeatures
} from '../../contracts/ports/security/toolIntent.ts';
import { MUTATING_TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { Jcs } from '../../foundation/jcs.ts';
import { ToolIntentPolicy } from '../util/api/toolIntent.ts';
import type { RiskScorerWeights } from "./toolRiskScorer/riskScorerWeights.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

export class ToolRiskScorer {
  private readonly weights: RiskScorerWeights;

  public constructor(weights: RiskScorerWeights) {
    if (
      weights === null || typeof weights !== 'object' ||
      typeof weights.base !== 'number' ||
      typeof weights.mutating !== 'number' ||
      typeof weights.argsBreadth !== 'number' ||
      typeof weights.argsBreadthMaxKeys !== 'number' ||
      typeof weights.kindWeights !== 'object' || weights.kindWeights === null ||
      typeof weights.riskAdder !== 'object' || weights.riskAdder === null
    ) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `defaults/kernel/riskScorer.json 形状非法（需要 base/mutating/argsBreadth/argsBreadthMaxKeys/kindWeights/riskAdder）`);
    }
    this.weights = Object.freeze({
      ...weights,
      kindWeights: Object.freeze({ ...weights.kindWeights }),
      riskAdder: Object.freeze({ ...weights.riskAdder }),
    });
  }

  /**
   * 打一次审批请求的确定性风险分（[0,1]，夹取；同输入同输出）。
   * @param request 审批请求（工具名 + 目标 + 参数）。
   * @returns 共形分数。
   */
  public score(request: ApprovalRequest): number {
    return this.scoreOf(this.featuresOf(request));
  }

  /**
   * 从审批请求提取风险特征（M47：AAT 保存这组输入，离线可重算分数）。
   * @param request 审批请求（工具名 + 参数）。
   * @returns 特征向量。
   */
  public featuresOf(request: ApprovalRequest): RiskFeatures {
    const intent = ToolIntentPolicy.classify({
      id: 'risk-score',
      name: request.toolName,
      arguments: request.args ?? {},
    });
    const argKeys = request.args === undefined ? 0 : Object.keys(request.args).length;
    return {
      toolName: request.toolName,
      argKeys,
      intentKind: intent.kind,
      intentRisk: intent.risk,
      // MUTATING_TOOL_NAMES 是 ToolName 严格联合集合；审批面的 toolName 是开放 string
      // （插件/远端工具）——按字符串视图判定，未登记工具名自然不命中。
      mutating: (MUTATING_TOOL_NAMES as ReadonlySet<string>).has(request.toolName),
    };
  }

  /**
   * 用同一权重公式把特征向量还原为风险分。
   * @param features 特征向量（AAT 记录/内核运行时同源）。
   * @returns 共形分数。
   */
  public scoreOf(features: RiskFeatures): number {
    const kindWeight =
      this.weights.kindWeights[features.intentKind] ?? this.weights.kindWeights['unknown']!;
    const riskAdder =
      this.weights.riskAdder[features.intentRisk] ?? this.weights.riskAdder['medium']!;
    const mutating = features.mutating ? this.weights.mutating : 0;
    const breadth =
      (Math.min(features.argKeys, this.weights.argsBreadthMaxKeys) / this.weights.argsBreadthMaxKeys) *
      this.weights.argsBreadth;
    const score = this.weights.base + kindWeight + riskAdder + mutating + breadth;
    return Math.min(1, Math.max(0, score));
  }

  /**
   * 风险权重模型摘要：`SHA-256(JCS(WEIGHTS))`。
   *
   * 离线复核器比对它：权重文件变化后旧证据不再静默「重算通过」，
   * 而是显式报 `CONFORMAL_RISK_MODEL_MISMATCH`（fail-closed）。
   * @returns 小写十六进制摘要。
   */
  public modelDigest(): string {
    return createHash('sha256').update(Jcs.serialize(this.weights), 'utf8').digest('hex');
  }
}

export const toolRiskScorer = new ToolRiskScorer(builtinDefaults.json('kernel/riskScorer') as RiskScorerWeights);
