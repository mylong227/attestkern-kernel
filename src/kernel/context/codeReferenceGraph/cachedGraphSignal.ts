import type { IndexedCorpus } from "../contextEngine.ts";
import type { GraphSignal } from "./graphSignal.ts";

/**
 * 按 root 缓存图信号（进程级，文件结构剧变时 clearGraphSignal 失效）。
 *
 * **有界**（2026-09-19 堆爆审计）：进程级 Map 必须有上限——长驻进程（server / 多工作区）里
 * 每个 root 都会留一份「图 + 文件中心性」，无上限就是同一类无界增长。上限 {@link MAX_CACHED_ROOTS}
 * 按**插入序**淘汰最旧一条（Map 保序），并用 `clearGraphSignal` 提供显式失效。
 *
 * **陈旧防护（2026-10-03 修，审计 C7）**：缓存值挂**语料实例**（`{ corpus, signal }`），
 * 命中时校验实例同一性。此前只按 root 键，而语料缓存（CorpusIndexCache）在 TTL 到期时会
 * 自动重建新 IndexedCorpus（符号数量与顺序可变），图信号却留着旧实例的符号下标——
 * `graphNeighborFileRoute` 拿旧下标索引新符号数组，邻居映射静默错文件（越界项被 `?.file` 吞掉），
 * 检索错而不报。挂实例同一性后，语料重建即自动重建图信号，与语料生命周期严格同步。
 */
export interface CachedGraphSignal {
  readonly corpus: IndexedCorpus;
  readonly signal: GraphSignal;
}
