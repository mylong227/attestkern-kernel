import { createHash } from 'node:crypto';
import type { Embedding } from '../../contracts/ports/model/embedding/embedding.ts';
import type { EmbeddingCacheStats } from "./embeddingContentCache/embeddingCacheStats.ts";
export type { EmbeddingCacheOptions } from "./embeddingContentCache/embeddingCacheOptions.ts";
export type { EmbeddingCacheStats } from "./embeddingContentCache/embeddingCacheStats.ts";

import type { EmbeddingCacheOptions } from "./embeddingContentCache/embeddingCacheOptions.ts";

/**
 * **嵌入内容缓存**：按「文本内容 + 角色」复用向量，跨语料版本有效。
 *
 * ## 它解决什么（2026-10-03，`docs/PROJECT_BOARD.md` §3.2）
 *
 * `SemanticIndexCache` 的缓存键含**语料实例身份**（审计 R3 的必要设计：否则旧索引会被拿去
 * 新语料里解析 `sym:<i>`，轻则静默丢弃、重则张冠李戴）。代价是：语料只要变一个文件，
 * 就是一个新语料对象 ⇒ 新键 ⇒ **整仓重新嵌入**。而嵌入是全链路最贵的一步
 * （本仓 3227 文件 / 6.7 万符号，用本地 ONNX 模型也是分钟级），一次编辑只改一两个文件，
 * 却要重算全部向量。
 *
 * 本缓存把「语料身份」与「内容身份」解耦：索引对象仍按语料身份重建（保持 R3 的正确性），
 * 但**每个待嵌入文本的向量**按内容复用 ⇒ 重建时只有真的变了的条目会真正调用模型。
 *
 * ## 键与作用域（诚实边界）
 *
 *  - 键 = `角色 \0 sha1(文本)`。**角色必须进键**：e5 家族对 query / passage 加不同前缀，
 *    同一文本在两个角色下的向量不同，混用会静默劣化召回。
 *  - 用哈希而不是原始文本作键：文件文档最大 8000 字符，直接作键会额外常驻一份派生文本；
 *    哈希键定长，代价是每次构建多一遍 SHA-1（本仓 6.7 万条量级实测 ~0.1s，相对嵌入可忽略）。
 *  - **假设同一模型**：端口契约里没有模型标识，故本缓存按「同一实例生命周期内模型不变」
 *    使用（生产装配里端口注入一次、随进程稳定）。`CachedEmbeddingPort` 另加一道维度校验：
 *    取回的向量长度与当前端口 `dim` 不符即视为未命中，兜住「换了不同维度模型」这一最常见的
 *    切换形态；同维不同模型的极端情形**未覆盖**，在此如实登记。
 *
 * ## 内存有界（按代际清扫，而不是简单 LRU）
 *
 * 每次成功构建前 `beginGeneration()`、成功后 `endGeneration()`：后者丢弃**本次构建没碰过**的条目。
 * 于是常驻向量 ≈ 一份当前索引的量级（与 `SemanticIndex` 自身持有的一样多），
 * 既不会随编辑次数单调增长，也不会因为 LRU 太小而在下一次编辑时几乎全部未命中而退化。
 */
export class EmbeddingContentCache {
  /**
   * 默认条目上限（2026-11-10 内存审计）。
   *
   * 查询向量同样写这张表（每个回合的 query 文本都不同），而「只读会话不触发重建」
   * ⇒ 旧实现只靠代际清扫，查询条目随回合数单调增长。8192 条 × 单条约 3–8 KB ≈ 数十 MB
   * 上界；淘汰只影响命中率，不影响正确性。
   */
  public static readonly DEFAULT_MAX_ENTRIES = 8192;

  /** 条目：向量 + 最近一次被使用的成功构建轮次。 */
  private readonly entries = new Map<string, { vector: Embedding; cycle: number }>();
  /** 条目上限（≤0 视为无上限，仅测试/特殊装配使用）。 */
  private readonly maxEntries: number;
  /** 当前成功构建轮次（`endGeneration` 成功后 +1；**失败不推进**——保留窗不左移）。 */
  private cycle = 0;
  /** 本轮（begin 至 end/abort 之间）写入的键（abort 只回收这批——上一代的命中续用不被误删）。 */
  private readonly currentWrites = new Set<string>();
  /** 命中次数（观测用，单调递增，不随清扫回退）。 */
  private hits = 0;
  /** 未命中次数（= 真实调用模型的文本条数；观测用，单调递增）。 */
  private misses = 0;

  /**
   * @param options 条目上限（缺省 {@link EmbeddingContentCache.DEFAULT_MAX_ENTRIES}）。
   */
  public constructor(options: EmbeddingCacheOptions = {}) {
    this.maxEntries =
      options.maxEntries !== undefined && Number.isFinite(options.maxEntries)
        ? Math.floor(options.maxEntries)
        : EmbeddingContentCache.DEFAULT_MAX_ENTRIES;
  }

  /**
   * 查表。
   * @param text 待嵌入文本。
   * @param role 文本角色（`undefined` = 未指定，与 `'document'` 区分开）。
   * @param dim 当前端口的向量维度（长度不符即视为未命中）。
   * @returns 命中的向量；未命中返回 undefined。
   */
  public lookup(text: string, role: string | undefined, dim: number): Embedding | undefined {
    const key = EmbeddingContentCache.keyOf(text, role);
    const entry = this.entries.get(key);
    if (entry === undefined || entry.vector.length !== dim) {
      this.misses += 1;
      return undefined;
    }
    entry.cycle = this.cycle;
    // LRU 续命（Map 插入序；淘汰只影响命中率）。
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits += 1;
    return entry.vector;
  }

  /**
   * 写入（未命中后由调用方填）。同一键重复写入以最新为准。
   * @param text 待嵌入文本。
   * @param role 文本角色。
   * @param vector 模型返回的向量。
   * @returns 无返回值。
   */
  public store(text: string, role: string | undefined, vector: Embedding): void {
    const key = EmbeddingContentCache.keyOf(text, role);
    this.entries.delete(key);
    this.entries.set(key, {
      vector,
      cycle: this.cycle,
    });
    this.currentWrites.add(key);
    if (this.maxEntries > 0) {
      while (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next();
        // 循环条件保证 entries 非空 ⇒ 迭代器必有值，`done` 分支不可达（类型收口）。
        /* v8 ignore next 1 */
        if (oldest.done === true) return;
        this.entries.delete(oldest.value);
      }
    }
  }

  /** 开始新一轮构建（构建前调用）：重置本代写入跟踪（此后 store 的键由 abort 精确回收）。
   * @returns 无返回值。
   */
  public beginGeneration(): void {
    this.currentWrites.clear();
  }

  /** 结束一轮（**构建成功后**调用）：保留窗 = 本轮 + 上一成功构建的条目，更早的清扫。
   *
   * 为什么只在成功后清扫：构建失败（模型离线/维度不符抛错）时只写入了部分条目，
   * 此时清扫会把上一轮的可用向量一并丢掉，下次重试要从零开始嵌入。
   *
   * M89 保留窗（原为「只保留本代」）：`SemanticIndexCache` 一个实例服务多 workspace root，
   * A root 的构建会把 B root 上一次构建的全部文档向量扫掉 ⇒ B 下次重建整仓重嵌入
   * （嵌入是分钟级成本）。保留一窗即可让交替构建互不误伤；未被再碰的条目在其后
   * **两次成功构建**内回收，总量仍受 `maxEntries` LRU 上界约束。
   *
   * M92 二轮（cycle 语义替换原双步进 generation）：轮次只在**成功**构建后推进——
   * 失败构建（abort）不再让计数空转，交替/失败混合序列下保留窗不左移。
   * @returns 无返回值。
   */
  public endGeneration(): void {
    // 保留窗「本轮 + 上一成功构建」：清扫 cycle < 当前-1（本轮条目 stamp = 当前）。
    const keepFrom = this.cycle - 1;
    for (const [key, entry] of [...this.entries]) {
      if (entry.cycle < keepFrom) {
        this.entries.delete(key);
      }
    }
    this.cycle += 1;
    this.currentWrites.clear();
  }

  /**
   * 放弃本轮（**构建失败时调用**）：只回收**本轮写入**的条目，轮次不推进。
   *
   * 为什么只删写入键、不动轮次（M92 二轮 P2-2）：旧实现按「stamp === 当前代」删——
   * 构建期间被 lookup 命中续用的上一代向量会被重盖章成当前代，连带误删；且失败让
   * 代数空转一格，重试成功后保留窗整体左移，交替构建的「不互扫」承诺失效。
   * 写入键跟踪让 abort 精确回收「本代写入」，上一代命中续用与保留窗序列都不受影响；
   * 持续失败也不会留无人清扫的向量（写入键每轮重置）。
   * @returns 无返回值。
   */
  public abortGeneration(): void {
    for (const key of this.currentWrites) {
      this.entries.delete(key);
    }
    this.currentWrites.clear();
  }

  /** 清空（`SemanticIndexCache.clear(root)` 时一并调用，保持两类缓存一致）。
   * @returns 无返回值。
   */
  public clear(): void {
    this.entries.clear();
  }

  /**
   * 统计。
   * @returns `{ hits, misses, entries }`。
   */
  public stats(): EmbeddingCacheStats {
    return { hits: this.hits, misses: this.misses, entries: this.entries.size };
  }

  /**
   * 缓存键：`角色 \0 sha1(文本)`。
   * @param text 待嵌入文本。
   * @param role 文本角色（undefined 记为 `-`，与 `'document'` 区分）。
   * @returns 定长键。
   */
  private static keyOf(text: string, role: string | undefined): string {
    return `${role ?? '-'}\u0000${createHash('sha1').update(text, 'utf8').digest('hex')}`;
  }
}
