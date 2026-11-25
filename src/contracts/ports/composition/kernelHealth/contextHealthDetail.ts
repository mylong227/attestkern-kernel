
/** context 分区（M61 引入，M64/M94 扩展）：语义召回诚实标记 + prompt cache 读数 + 工具结果预算读数。 */
export interface ContextHealthDetail extends Record<string, unknown> {
  /** 语义召回：requested=配置/env 请求；active=嵌入端口实际在位。requested&&!active ⇒ SEMANTIC_RECALL_DEGRADED。 */
  readonly semanticRecall: { readonly requested: boolean; readonly active: boolean };
  /** 最近一次 prompt cache 读数（M64；从未观测为缺省——absent ≠ degraded）。 */
  readonly cache?: {
    readonly recordedAtMs: number;
    readonly prefixReuseRatio?: number | undefined;
    readonly promptTokens?: number | undefined;
    readonly cachedPromptTokens?: number | undefined;
  } | undefined;
  /** 最近一次工具结果预算读数（M94；回合级 spill/trim/snip 统一账目；从未观测为缺省）。 */
  readonly budget?: {
    readonly recordedAtMs: number;
    readonly spilledResults?: number | undefined;
    readonly spilledBytesSaved?: number | undefined;
    readonly trimmedToolResults?: number | undefined;
    readonly trimmedMessages?: number | undefined;
    readonly snippedToolResults?: number | undefined;
    readonly trimmedCharsSaved?: number | undefined;
  } | undefined;
}
