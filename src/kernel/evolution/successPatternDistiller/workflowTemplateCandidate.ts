import type { WorkflowTemplate } from "../../capability/schemas/workflowTemplateSchema.ts";

/** 蒸馏出的工作流模板候选（进 L1 注册表前的形状）。 */
export interface WorkflowTemplateCandidate {
  /** 候选资产本体（`WorkflowTemplateSchema.validate` 必须通过）。 */
  readonly asset: WorkflowTemplate;
  /** 聚类签名（组合键去重升序 `'|'` 连接；与信号 `key` 同构）。 */
  readonly signature: string;
  /** 观测到该组合的成功次数（≥ 阈值才成候选）。 */
  readonly frequency: number;
  /**
   * 信任档：蒸馏产物**不是** `core`——它由生产观测归纳而来，属"需要治理面"的一档。
   * 与 ADR-0009 的档位语义对齐：`signed` = 经校验/有出处的产物（模板走 Schema 校验 + 台账）。
   */
  readonly trustTier: 'signed';
  /** 审计证据（人类可读单行；**只存不解析**，见模块注释的 M3 纪律）。 */
  readonly evidence: readonly string[];
}
