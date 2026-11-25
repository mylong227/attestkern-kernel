import type { CorpusFileArtifact } from "../corpusFileArtifact.ts";

/** 索引选项：morph 开启 camelCase 拆分 + 词形变体归并（默认开，关闭即退化回 Baseline）。 */
export interface IndexOptions {
  readonly morph?: boolean;
  /**
   * light 模式（**默认开**）：跳过频域共振谱、代码图两项重索引。
   *
   * 默认值口径变更（2026-09-19）：此前默认是 **full**（`opts.light === true` 才 light），
   * 于是「不传 light」的调用方会静默吃到 full 模式一个数量级的内存代价（实测 `src/` 3 MiB
   * 语料 ⇒ 峰值 RSS 1,522 MB）。现改为 **`light !== false`**——安全档为默认，重量档必须显式关。
   * 真的需要 `corpus.codeGraph` / 频谱的评测脚本请显式传 `light: false`，并受
   * {@link ContextEngine.MAX_TOTAL_BYTES_FULL} 硬预算约束。
   *
   * 2026-09-05 诚实重测：三项在 omniharness 语料上实测均零增益或净负面
   * （频谱同 corpus 隔离对照纯零效应；graph −3.6pp 确认负），故生产保持禁用。
   * LSA 路已于 G19 删除（同一批实测：召回持平、无增量）。
   */
  readonly light?: boolean;
  /**
   * BM25 打分参数 `k1`（词频饱和）覆盖；缺省用 `Bm25Index` 默认 1.5。
   * 索引（df / 文档长度）与 k1/b 无关，故此值仅决定两索引的构造期默认；
   * 逐次调参扫描可直接用 `query` 的 search 期覆盖，无需重建语料。
   */
  readonly bm25K1?: number;
  /** BM25 打分参数 `b`（长度归一化）覆盖；缺省用 `Bm25Index` 默认 0.75。 */
  readonly bm25B?: number;
  /** 语料遍历的文件数上限（缺省 {@link ContextEngine.MAX_FILES}）。 */
  readonly maxFiles?: number;
  /** 单文件字节上限（缺省 {@link ContextEngine.MAX_FILE_BYTES}）。 */
  readonly maxFileBytes?: number;
  /** 语料总字节预算（缺省 {@link ContextEngine.MAX_TOTAL_BYTES}）。 */
  readonly maxTotalBytes?: number;
  /** full 模式告警阈值覆盖（缺省 {@link ContextEngine.FULL_MODE_WARN_BYTES}；便于单测）。 */
  readonly fullModeWarnBytes?: number;
  /**
   * 产物接收器（可选）：全量索引时把**逐文件解析产物**写进这张表，供
   * `CorpusIncrementalUpdater` 后续增量重建时按内容哈希复用（省掉重复的分词与抽符号）。
   *
   * 为什么由调用方传表而不在引擎内缓存：产物的生命期与**语料缓存条目**一致
   * （`CorpusIndexCache` 的 LRU 条目），引擎自身无状态、不得持有跨调用状态。
   */
  readonly artifactSink?: Map<string, CorpusFileArtifact> | undefined;
}
