import type { CompactionState } from "../../../../contracts/ports/context/compactionState.ts";
import type { ModelMessage } from "../../../../contracts/ports/model/model.ts";
import type { CompactionStateAuditResult } from "../compactionStateAudit.ts";
import type { CompactionTriggerSignalsResult } from "../compactionTriggerSignals.ts";
import type { ShrinkReport } from "./shrinkReport.ts";

/** 上下文压缩结果。 */
export interface CompactionResult {
  readonly messages: readonly ModelMessage[];
  readonly compacted: boolean;
  readonly summary?: string;
  /** V2：本次调用后生效的压缩状态（未压缩为 undefined）。 */
  readonly state?: CompactionState;
  /** 本次发往模型的消息文本的无损收缩度量（关闭收缩时为 undefined）。 */
  readonly shrink?: ShrinkReport;
  /**
   * 摘要是否**降级**（无模型/模型失败/远程摘要失败 ⇒ 拿到了占位摘要）。
   *
   * 降级时仍然返回可用的 messages（本次请求不能炸），但**不会写回 `state`**：
   * 把占位摘要写进游标等于让后续每一步都复用它，一次 429 就会让长会话永久失忆。
   */
  readonly degraded?: boolean;
  /**
   * 压缩后**状态审计**（U2-1，shadow）：四类关键工作状态（已改文件/验证命令/未完成待办/
   * 结构段）是否仍在摘要或台账里。只上报不改变产物；降级占位摘要不审计（占位无信息可核对）。
   */
  readonly stateAudit?: CompactionStateAuditResult;
  /**
   * 触发信号（U2-1，shadow）：预算占比 / 轮数 / 工具结果占比 / 重复率 + 组合规则的参考判定。
   * 仅在真正走到「压或不压」的决策点时给出（游标复用快路径不算）；不改决策，供对照数据消费。
   */
  readonly signals?: CompactionTriggerSignalsResult;
}
