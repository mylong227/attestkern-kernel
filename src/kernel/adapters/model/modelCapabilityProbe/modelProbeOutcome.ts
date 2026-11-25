
/** 单条探针结果。 */
export interface ModelProbeOutcome {
  /** 探针 id（机器可读：basic/toolCalling/parallelTools/jsonOutput/reasoningEffort/streaming）。 */
  readonly id: string;
  /** 可读标题。 */
  readonly title: string;
  /** pass=符合预期；fail=模型行为不符；error=请求层异常；unsupported=端口未提供该面。 */
  readonly status: 'pass' | 'fail' | 'error' | 'unsupported';
  /** 证据（一句话）。 */
  readonly detail: string;
}
