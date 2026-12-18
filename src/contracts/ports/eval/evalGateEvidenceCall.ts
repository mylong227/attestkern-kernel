/** 发布证据中的单次工具调用（与 run 层 TrajectoryCall 同构，契约层独立定义）。 */
export interface EvalGateEvidenceCall {
  readonly callId: string;
  readonly name: string;
  readonly argsDigest: string;
  readonly ok?: boolean | undefined;
}
