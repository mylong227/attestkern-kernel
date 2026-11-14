/**
 * 语义召回配置段（M61）——`omniharness.json` / `OmniHarnessConfig.semanticRecall`。
 *
 * 缺省 `mode:'off'`（嵌入适配器是可选依赖动态 import + 本地 ONNX 权重，显式开启）；
 * 开启后装配层构造 `TransformersEmbeddingAdapter`（磁盘向量缓存默认接线），repo-map 走
 * 「BM25 ∪ 语义 RRF」混合路径。嵌入器缺失/失败 ⇒ BM25-only 降档 + `SEMANTIC_RECALL_DEGRADED`
 * 如实入诊断（不静默假装语义在位）。env `OMNI_SEMANTIC_RECALL=1` 保留为**段缺省时的别名**
 * （显式 `mode` 恒优先）；出厂值在 `defaults/kernel/semantic-recall.json`，
 * 严格校验见 `kernel/config/semanticRecallConfigValidator`。
 */
export interface SemanticRecallConfig {
  /** off = 纯 BM25（缺省）；on = 构造嵌入适配器并启用混合检索。 */
  readonly mode?: 'off' | 'on' | undefined;
}
