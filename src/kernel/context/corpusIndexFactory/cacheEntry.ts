import { type IndexedCorpus } from "../contextEngine.ts";
import type { CorpusFileArtifact } from "../corpusFileArtifact.ts";

export interface CacheEntry {

  /** 已构建的语料索引。 */

  readonly corpus: IndexedCorpus;

  /** 索引完成时刻（Date.now()）。 */

  readonly indexedAt: number;

  /** 最近一次命中时刻（空闲淘汰用）。 */

  readonly lastAccess: number;

  /**

   * 索引时各参与文件（rel 路径）与其**内容哈希**拼成的有序签名；TTL 到期时比对以决定是否复用。

   * 文件集合或任一文件内容变化 ⇒ 签名变化 ⇒ 重建。

   */

  readonly contentSig: string;

  /**

   * 逐文件 `rel:mtimeMs:size` 的轻量签名（2026-10-23）。

   *

   * 只在 `fs.watch` 可用且未收到变更事件时作为**无需读文件**的快速复核；

   * 不看 mtime 单独下结论（watcher 不可用/有事件 ⇒ 仍走内容哈希）。

   */

  readonly statSig: string;

  /**

   * 逐文件解析产物（rel → 产物），供 `CorpusIncrementalUpdater` 按内容哈希复用。

   * 生命期与本条目一致（LRU 驱逐即释放）；首次全量索引时由 `artifactSink` 写入。

   */

  readonly artifacts: ReadonlyMap<string, CorpusFileArtifact>;

  /** 估算堆占用（字节；用于 `maxBytes` 预算，不是精确 RSS）。 */

  readonly estimatedBytes: number;

}
