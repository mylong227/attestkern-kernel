
/** 一次成功观测（有界缓冲里的记录）。 */
export interface SuccessObservation {
  /** 组合键（去重升序 `'|'` 连接）。 */
  readonly signature: string;
  /** 组合成员（保留原始顺序，用于构造流程步骤）。 */
  readonly combination: readonly string[];
  /** 审计证据。 */
  readonly evidence: string;
}
