
/** 补丁计划中的一步。 */
export interface PatchStep {
  /** 稳定 id（reproduce/inspect/fix/verify）。 */
  readonly id: 'reproduce' | 'inspect' | 'fix' | 'verify';
  /** 标题。 */
  readonly title: string;
  /** 可执行细节。 */
  readonly detail: string;
}
