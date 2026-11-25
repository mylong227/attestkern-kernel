
/**
 * repo-map 结果的**单槽位 memo**（审计 §2.4 前半：`repo-map 结果零记忆化`）。
 *
 * ## 为什么需要
 *
 * `core/stepContextBuilder.ts` 每步都调 repo-map，而它推导出的查询文本在同一回合内
 * **逐字相同**（`deriveQueryText` 取最近至多 3 条 user 消息）。BM25 侧已有索引缓存
 * （`CorpusIndexCache`），但「检索 + 精排 + 梯度投送格式化」这一整段每步都在重做。
 *
 * ## 为什么不会读到陈旧结果（关键设计）
 *
 * 语料是**会变的**（agent 自己改文件），所以「按查询文本缓存」有读陈旧的风险。本类的做法是
 * **同时比对语料实例**：`CorpusIndexCache` 每次（重新）建索引都会产出**新的对象实例**，
 * 因此只要 `corpus` 引用变了（TTL 到期重扫、被驱逐后重建、`clear()`），memo 立刻 miss。
 * 这比「按 TTL 猜」精确：**缓存生命期严格不长于语料实例的生命期**。
 *
 * 单槽位（而非多槽位）是刻意的：同一回合内查询逐字相同、且 step 之间交替极少，
 * 单槽位命中率已接近上限，而它**不需要任何淘汰策略**、内存恒定（一份文本）。
 */

/** repo-map memo 的一次命中/未命中判定结果。 */
export interface RepoMapMemoHit {
  /** 是否命中（true 时 `text` 可直接返回）。 */
  readonly hit: boolean;
  /** 命中时的缓存文本（可能是 `null`——「无结果」也是合法结果，必须一并缓存）。 */
  readonly text: string | null;
}
