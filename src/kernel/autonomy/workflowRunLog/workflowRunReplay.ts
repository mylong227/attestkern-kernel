import type { WorkflowStepStatus } from "../../../contracts/ports/autonomy/workflowStepStatus.ts";
import type { VerificationState } from "../../../contracts/ports/runtime/completionGate/verificationState.ts";
import type { WorkflowRunHeader } from "./workflowRunHeader.ts";
import type { WorkflowEvidence } from './workflowEvidence.ts';

/** 续跑所需的**回放状态**（只读投影，不让调用方拿到半解析的内部结构）。 */
export interface WorkflowRunReplay {
  readonly evidence?: ReadonlyMap<string, WorkflowEvidence>;
  readonly recovery?: ReadonlyMap<string, NonNullable<import('../workflowTypes/workflowStepResult.ts').WorkflowStepResult['recovery']>>;
  /** 运行首行（含规格与并发上限）。 */
  readonly header: WorkflowRunHeader;
  /** 已有终态的步骤（done / failed / skipped / blocked / cancelled）。 */
  readonly statuses: ReadonlyMap<string, WorkflowStepStatus>;
  /** `done` 步骤的产出（可直接注入下游 prompt）。 */
  readonly outputs: ReadonlyMap<string, string>;
  /** 终态为 done 但**因步数耗尽截断**的步骤（续跑不得当作已完成）。 */
  readonly truncated: ReadonlySet<string>;
  /** 终态为 done 但**被熔断/取消**的步骤。 */
  readonly aborted: ReadonlySet<string>;
  /** 终态为 done 的步骤的验证状态（failed/unverified 不得读作已完成）。 */
  readonly verification: ReadonlyMap<string, VerificationState>;
  /** 真正启动过的步骤。单纯被阻塞或跳过不算已执行。 */
  readonly started?: ReadonlySet<string>;
  readonly inputHashes?: ReadonlyMap<string, string>;
  /** 写步骤最后一次成功时的产物摘要。失败或中断不能清掉旧版本约束。 */
  readonly artifacts?: ReadonlyMap<string, string | null>;
  /** 已开始但没有终态，写入效果未知。 */
  readonly interrupted: ReadonlySet<string>;
  /** 各步骤已发生的尝试次数（id → 次数）。 */
  readonly attempts: ReadonlyMap<string, number>;
  /** 上一次运行是否已写下 `run.end`。 */
  readonly ended: boolean;
}
