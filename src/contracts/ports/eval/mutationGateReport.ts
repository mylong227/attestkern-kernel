/** 变异锚点门禁报告：整体通过与逐锚点存活情况。 */
export interface MutationGateReport {
  /** 全部锚点存活且守卫充分时为 true。 */
  readonly ok: boolean;
  /** 逐锚点结果。 */
  readonly sites: readonly {
    readonly invariant: string;
    readonly tokenFound: boolean;
    readonly mutationReady: boolean;
    readonly testExists: boolean;
    readonly caseCount: number;
    readonly ok: boolean;
  }[];
}
