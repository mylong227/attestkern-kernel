import type { AttachmentSpillPort } from "../../../../contracts/ports/context/attachmentSpillPort.ts";
import type { ToolResultSpillerPort } from "../../../../contracts/ports/context/toolResultSpillerPort.ts";
import type { SupervisorPort } from '../../../../contracts/ports/runtime/supervisor/supervisorPort.ts';
import type { ToolResultBudgetMeter } from "../../../../foundation/toolResultBudgetMeter.ts";
import type { EnforcementMode } from "../../../../contracts/ports/security/enforcementMode.ts";
import type { ContentTrustTier } from "../../../../contracts/ports/security/trustTier/contentTrustTier.ts";

/** 工具结果管线装配项（全部为端口/配置，不含会话状态）。 */
export interface ToolResultPipelineOptions {
  /** 外溢器（可选）：超大输出入历史前先落后端，只留有界预览。 */
  readonly spiller?: ToolResultSpillerPort | undefined;
  /** 附件外置端口（可选）：大附件在记录前写盘，内存只留 path。 */
  readonly attachmentSpiller?: AttachmentSpillPort | undefined;
  /** 监督内核（可选）：工具执行成败上报健康信号。 */
  readonly supervisor?: SupervisorPort | undefined;
  /** 注入护栏模式（off / shadow / enforce）。 */
  readonly promptInjectionGuard?: boolean | EnforcementMode | undefined;
  /** 弱证据处置策略（缺省 block）。 */
  readonly promptInjectionGuardWeakPolicy?: 'block' | 'observe' | undefined;
  /** 各信任级的弱证据阈值覆盖（缺省用内置基线）。 */
  readonly promptInjectionGuardThresholds?: Partial<Record<ContentTrustTier, number>> | undefined;
  /** 工具结果预算计量器（M94，可选）：外溢事件入回合账；缺省 undefined = 不计量。 */
  readonly budgetMeter?: ToolResultBudgetMeter | undefined;
}
