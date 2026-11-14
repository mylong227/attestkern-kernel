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
  /**
   * 查询改写器（M66，可选）：`model` = 每步经 ModelPort 把多轮查询重写为自足查询
   * （语义级指代/省略修正）；缺省 off——规则版已裁撤（与派生器的消息拼接功能冗余，
   * 见 RESEARCH-2026-11G §3），质量对照经 LongMemEval 注入模式回填。
   */
  readonly rewriter?: 'off' | 'model' | undefined;
  /**
   * 检索精排器（M67，可选）：`model` = 守卫后候选经 ModelPort 语义精排再进预算裁剪
   * （LLM-as-judge 序数判定，零新增依赖）；缺省 off；预算降档时跳过（M63 阶梯联动）。
   */
  readonly rerank?: 'off' | 'model' | undefined;
}
