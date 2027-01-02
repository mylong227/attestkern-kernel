import type { ModelCapabilityEvidence } from './modelCapabilityEvidence.ts';
import type { ModelCapabilityStatus } from './modelCapabilityStatus.ts';

/**
 * 矩阵的一格。`controlled-pass` / `real-verified` 必须带证据（构造期校验，fail-closed）；
 * 其它状态不得附带证据——「声明」不是「验证」。
 */
export interface ModelCapabilityCell {
  readonly status: ModelCapabilityStatus;
  readonly evidence?: ModelCapabilityEvidence | undefined;
  /** 任何状态都可附带的说明：限制、适用范围、不支持的原因。 */
  readonly note?: string | undefined;
}
