/**
 * 检索供给配置段（M60）——`omniharness.json` / `OmniHarnessConfig.retrievalContext`。
 *
 * 缺省 `mode:'off'`（推入式检索是新增注意力面，显式开启）；开启后每步上下文组装时
 * 按预算注入会话历史检索片段。出厂值在 `defaults/kernel/retrieval-context.json`，
 * 严格校验见 `kernel/config/retrievalContextConfigValidator`（未知键 / 非法枚举 / 上界区间）。
 */
export interface RetrievalContextConfig {
  /** off = 完全关闭（缺省）；bm25 = 开启（BM25 会话历史检索供给）。 */
  readonly mode?: 'off' | 'bm25' | undefined;
  /** 单步最多注入条数（正整数；出厂 4）。 */
  readonly maxSnippets?: number | undefined;
  /** 注入 token 上界（正整数；出厂 600）。 */
  readonly maxTokens?: number | undefined;
}
