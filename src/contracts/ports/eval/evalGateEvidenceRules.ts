/** 发布证据的轨迹评分规则（四件套；全部可选，未启用项不参与判定）。 */
export interface EvalGateEvidenceRules {
  readonly maxSteps?: number | undefined;
  readonly toolWhitelist?: readonly string[] | undefined;
  readonly loopRepeatThreshold?: number | undefined;
  readonly maxErrorRate?: number | undefined;
}
