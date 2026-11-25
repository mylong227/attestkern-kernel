
/** 证据账本摘要（VER-02）。 */
export interface EvidenceSummary {
  /** 本回合是否发起过工具调用。 */
  readonly hasToolCalls: boolean;
  /** 本回合是否有成功的工具结果。 */
  readonly hasSuccessfulTool: boolean;
  /** 本回合是否产生了任何工具结果（没有结果时无法判断“全失败”）。 */
  readonly hasToolResults: boolean;
  /** 成功工具名（去重、按出现顺序）。 */
  readonly successfulTools: readonly string[];
  /** 失败工具结果条数。 */
  readonly failedTools: number;
}
