
/** 一条问题（从工具参数规整而来）。 */
export interface AskQuestionSpec {
  /** 稳定 id（重复 id 会被去重为 `id#index`）。 */
  readonly id: string;
  /** 问题正文。 */
  readonly question: string;
  /** 可选短标题。 */
  readonly header?: string | undefined;
  /** 可选项标签。 */
  readonly options?: readonly string[] | undefined;
}
