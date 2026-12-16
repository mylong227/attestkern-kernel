/** 一次 conformance 运行的观察：每个检查项的通过/失败（机读，不含人读文案）。 */
export interface ConformanceObservation {
  readonly requirementSet: string;
  readonly requirementsHash: string;
  /** 检查项 id → 是否通过。 */
  readonly results: Readonly<Record<string, boolean>>;
}
