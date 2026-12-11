import type { RetrievalDoc } from '../../../contracts/ports/retrieval/retrievalDoc.ts';
import type { RetrievalHit } from '../../../contracts/ports/retrieval/retrievalHit.ts';
import type { RetrievalPort } from '../../../contracts/ports/retrieval/retrievalPort.ts';
import { Bm25Index } from '../../search/bm25Index.ts';
import type { Bm25MemoryIndexOptions } from "./bm25MemoryIndex/bm25MemoryIndexOptions.ts";
export type { Bm25MemoryIndexOptions } from "./bm25MemoryIndex/bm25MemoryIndexOptions.ts";

/**
 * @beta
 * 内存 BM25 会话检索引擎（#M2）：复用 #M1 的无第三方依赖 Okapi BM25 内核，
 * 对会话历史事件做全文检索，使模型可跨长对话 recall 历史细节。
 *
 * 索引按「插入顺序」维护文档数组；检索时按需建 BM25 索引。
 *
 * 2026-10-25（F8）：`index()` 在已有内核时走 `addDocument` **增量**，不再把每条新事件
 * 都标脏、下次检索全量重建 1 MB 语料（实测 tokenize/addDocuments ≈0.7 s/次）。
 * `remove()` 会重排数组下标，仍必须整体重建；此时把内核置空，下次检索重建。
 *
 * 2026-11-08 审计 P1（幂等索引）：`index()` 改为**按文档 id upsert**。为什么必须：
 * `SessionRecorder` 每次 resume/fork 都会在构造期把整段历史重新索引进同一个共享
 * `runtime.retrieval`，而旧实现是无条件 `push` ⇒ 同一会话 resume N 次就有 N 份重复文档，
 * `size` 随续跑次数单调膨胀、`memory_search` 对同一段历史返回多条重复命中，且新记录器的
 * 检索 `seq` 从 0 重编，与旧文档的 seq 交错。upsert 后「索引内容 = 事件 id 集合」，重复
 * 索引同一批事件既不增文档也不产生重复命中（`seq` 取最后一次索引的编号，检索只按得分
 * 排序，不影响命中集合）。
 *
 * ## 内存有界（2026-11-10 审计 P0）
 *
 * 本类是**进程级共享**的默认检索后端（`corePortsAssembler` 只构造一次），而
 * `SessionRecorder` 会把每个会话的 user / assistant / tool_result 文本持续索引进来。
 * 旧实现只有「回卷时 remove」这一条删除通路，正常运行下 `docs` 只增不减 ⇒ 长驻服务
 * （多会话、长会话）的堆占用随会话总量单调增长，最终 OOM。
 *
 * 现在按「文档条数 + 正文总字符数」双预算做 FIFO 淘汰：超限时一次性丢到预算的 90%
 * （摊还，避免每来一条就整体重建）。淘汰后 BM25 内核置空，下次检索用剩余文档重建
 * （词表与倒排表随之缩小）。取舍如实登记：被淘汰的历史不可再被 `memory_search` 召回；
 * 预算对「当前会话集合」是硬上限，单条超大文档在只保留它时允许超预算（文档正文本身
 * 已在事件流里，索引侧再复制一份无法通过丢弃自身解决）。
 */
export class Bm25MemoryIndex implements RetrievalPort {
  /** 适配器名，与端口契约一致：固定为 'bm25-memory'。 */
  public readonly name = 'bm25-memory';

  /** 默认文档条数上限（约等于 4000 条会话事件；再多也超出「跨长对话召回」的实际需要）。 */
  public static readonly DEFAULT_MAX_DOCS = 4096;
  /** 默认正文总字符上限（8 MiB 原文；分词后的 token id 与倒排表另计，量级同阶）。 */
  public static readonly DEFAULT_MAX_CHARS = 8 * 1024 * 1024;

  /** 触发淘汰时回落到预算的比例（留出后续批量追加的余量）。 */
  private static readonly TRIM_RATIO = 0.9;

  /** 文档条数上限。 */
  private readonly maxDocs: number;
  /** 正文总字符上限。 */
  private readonly maxChars: number;

  /** 已索引文档数组（插入顺序即文档下标）。 */
  private docs: RetrievalDoc[] = [];
  /** 文档 id → 下标（upsert 定位用；与 `docs` 严格同步）。 */
  private readonly positions = new Map<string, number>();
  /** 已索引正文的字符总数（`docs[*].text.length` 之和，淘汰判据）。 */
  private totalChars = 0;
  /** 累计被预算淘汰的文档数（诊断/判据：只增不减）。 */
  private evictedCount = 0;
  /** 保留中的活动会话（其文档不参与预算淘汰）。 */
  private readonly activeSessions = new Set<string>();
  /** 惰性重建的 BM25 内核（首次检索或标记脏后重建）。 */
  private bm25: Bm25Index | undefined;
  /** 索引脏标记：docs 有新增而 bm25 尚未重建时为 true。 */
  private dirty = false;
  /** 全量重建次数（诊断/判据：增量追加不得增加它）。 */
  private rebuildCount = 0;

  /**
   * @param options 有界预算；缺省取类常量。
   */
  public constructor(options: Bm25MemoryIndexOptions = {}) {
    this.maxDocs = Bm25MemoryIndex.positiveOr(options.maxDocs, Bm25MemoryIndex.DEFAULT_MAX_DOCS);
    this.maxChars = Bm25MemoryIndex.positiveOr(options.maxChars, Bm25MemoryIndex.DEFAULT_MAX_CHARS);
  }

  /** 索引一条会话文档（同 id 幂等：替换既有文档，不追加重复项）。
   * @param doc 会话文档（含 sessionId 与正文 text）；新 id 走增量追加，同 id 覆盖旧项。
   * @returns 无返回值。
   */
  public index(doc: RetrievalDoc): void {
    const existing = this.positions.get(doc.id);
    if (existing !== undefined) {
      const prior = this.docs[existing];
      // positions 与 docs 同步维护，命中下标必有文档；`?? 0` 只为类型收口。
      /* v8 ignore next 1 */
      this.totalChars += doc.text.length - (prior?.text.length ?? 0);
      this.docs[existing] = doc;
      if (prior?.text !== doc.text) {
        // 同 id 但正文变了（同一事件被重建/改写）：BM25 内核里仍是旧词频，无法原地替换，
        // 置空待下次检索整体重建（与 remove 的重建口径一致）。
        this.bm25 = undefined;
        this.dirty = true;
      }
      this.trim();
      return;
    }
    this.positions.set(doc.id, this.docs.length);
    this.totalChars += doc.text.length;
    this.docs.push(doc);
    if (this.bm25 === undefined) {
      this.dirty = true;
      this.trim();
      return;
    }
    // 刚 push 的文档正好是内核的下一个槽位（插入顺序 = 文档 id）。
    this.bm25.addDocument(Bm25Index.tokenize(doc.text));
    this.dirty = false;
    this.trim();
  }

  /** 检索：自然语言查询 → 降序得分片段，可限定 sessionId。
   * @param query 自然语言查询（空白查询直接返回空）。
   * @param limit 返回条数上限（<=0 返回空）。
   * @param sessionId 可选会话过滤：仅返回该会话的文档。
   * @returns 按得分降序的命中列表（文档 + BM25 得分）；必要时先全量重建索引。
   */
  public search(query: string, limit: number, sessionId?: string): readonly RetrievalHit[] {
    const trimmed = query.trim();
    if (trimmed === '' || limit <= 0) {
      return [];
    }
    if (this.dirty || this.bm25 === undefined) {
      this.rebuild();
    }
    // 会话过滤必须在**取 top-N 之前**生效（2026-11-10 审计）：索引是进程级共享的，
    // 旧实现先全局取 limit 条再按 sessionId 过滤 ⇒ 其它会话的高分文档会挤掉本会话命中，
    // 表现为 memory_search 对当前会话「静默漏召回」。有过滤时取全量命中再截断。
    const hits = (this.bm25 as Bm25Index).search(
      Bm25Index.tokenize(trimmed),
      sessionId === undefined ? limit : this.docs.length,
    );
    const result: RetrievalHit[] = [];
    for (const hit of hits) {
      const doc = this.docs[hit.id];
      // BM25 命中 id 即 docs 下标（rebuild 用当前数组建索引），必命中。
      /* v8 ignore next 3 */
      if (doc === undefined) {
        continue;
      }
      if (sessionId !== undefined && doc.sessionId !== sessionId) {
        continue;
      }
      result.push({ doc, score: hit.score });
      if (result.length >= limit) break;
    }
    return result;
  }

  /** 当前索引文档数。
   * @returns 已索引（含未重建）的文档总数。
   */
  public get size(): number {
    return this.docs.length;
  }

  /** 当前索引正文的字符总数（内存观测/判据用；恒 ≤ `maxChars`，单条超预算时除外）。
   * @returns 字符总数。
   */
  public get chars(): number {
    return this.totalChars;
  }

  /** 累计被预算淘汰的文档数（诊断用；只增不减）。
   * @returns 淘汰条数。
   */
  public get evictions(): number {
    return this.evictedCount;
  }

  /**
   * 保留某会话的文档（活动会话不参与淘汰；2026-11-10 信息保全）。
   *
   * 为什么需要：索引淘汰若把**正在跑的会话**历史删掉，`memory_search` 会在会话中途
   * 静默漏召回——用户信息还在磁盘上，但模型读不到。活动会话改为只受自身历史长度约束；
   * 会话结束（release）后其文档才重新进入可淘汰集合，再次 resume 时 SessionRecorder
   * 会从存档重放并重新索引。
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  public retainSession(sessionId: string): void {
    this.activeSessions.add(sessionId);
  }

  /**
   * 释放会话保留；其文档立即回到可淘汰集合（按预算触发淘汰）。
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  public releaseSession(sessionId: string): void {
    this.activeSessions.delete(sessionId);
    this.trim();
  }

  /** 全量重建次数（诊断用；增量追加不增加）。 */
  public get rebuilds(): number {
    return this.rebuildCount;
  }

  /**
   * 反注册若干文档（检查点回滚后清理「已被撤销」的召回源）。
   *
   * 实现说明：`docs` 是数组（下标即 BM25 文档 id），故移除后必须整体重建——不能只标记脏，
   * 因为 `rebuild()` 用的是数组**当前**下标，过滤后下标自然重排，命中 id 与 `docs[hit.id]`
   * 仍严格对齐（这正是本类无需 map 的原因）。`positions` 必须随数组一起重排。
   * @param ids 要移除的文档 id（不存在的 id 静默忽略）。
   * @returns 实际移除的文档数。
   */
  public remove(ids: readonly string[]): number {
    if (ids.length === 0 || this.docs.length === 0) {
      return 0;
    }
    const drop = new Set(ids);
    const kept = this.docs.filter((doc) => !drop.has(doc.id));
    const removed = this.docs.length - kept.length;
    if (removed > 0) {
      this.docs = kept;
      this.totalChars = kept.reduce((sum, doc) => sum + doc.text.length, 0);
      this.reindexPositions();
      // 下标整体重排，增量内核无法原地修正；置空并在下次检索重建。
      this.bm25 = undefined;
      this.dirty = true;
    }
    return removed;
  }

  /**
   * 超预算时按 FIFO 淘汰最旧的文档，回落到预算的 90%。
   *
   * 为什么批量淘汰：逐条淘汰会让每次 `index()` 都付一次 O(淘汰量) 的重排 + 下次检索
   * 全量重建；一次丢到 90% 把重建摊到后续批量追加上。至少保留最新一条（单条超大文档
   * 允许超预算，见类注释的诚实边界）。
   * @returns 无返回值。
   */
  private trim(): void {
    if (this.docs.length <= this.maxDocs && this.totalChars <= this.maxChars) {
      return;
    }
    const targetDocs = Math.max(1, Math.floor(this.maxDocs * Bm25MemoryIndex.TRIM_RATIO));
    const targetChars = Math.max(1, Math.floor(this.maxChars * Bm25MemoryIndex.TRIM_RATIO));
    // 只淘汰**非活动会话**的文档（2026-11-10 信息保全）：活动会话的历史是用户正在
    // 使用的工作记忆，宁可暂时超预算，也不让它中途失忆。
    const dropped = new Set<number>();
    let chars = this.totalChars;
    for (let i = 0; i < this.docs.length; i += 1) {
      const doc = this.docs[i];
      // i < docs.length（循环上界），必命中；`continue` 只为类型收口。
      /* v8 ignore next 1 */
      if (doc === undefined) continue;
      if (this.activeSessions.has(doc.sessionId)) continue;
      if (this.docs.length - dropped.size <= targetDocs && chars <= targetChars) break;
      if (this.docs.length - dropped.size <= 1) break; // 至少留一条（单条超大文档边界）
      dropped.add(i);
      chars -= doc.text.length;
    }
    if (dropped.size === 0) {
      return;
    }
    this.docs = this.docs.filter((_, index) => !dropped.has(index));
    this.totalChars = chars;
    this.evictedCount += dropped.size;
    this.reindexPositions();
    this.bm25 = undefined;
    this.dirty = true;
  }

  /** 按当前 `docs` 顺序重建 id → 下标表（淘汰/删除后调用）。 */
  private reindexPositions(): void {
    this.positions.clear();
    let index = 0;
    for (const doc of this.docs) {
      this.positions.set(doc.id, index);
      index += 1;
    }
  }

  /** 用全量文档重建 BM25 索引（插入顺序即文档下标，与命中 id 对齐）。
   * @returns 无返回值。
   */
  private rebuild(): void {
    const next = new Bm25Index();
    next.addDocuments(this.docs.map((doc) => Bm25Index.tokenize(doc.text)));
    this.bm25 = next;
    this.dirty = false;
    this.rebuildCount += 1;
  }

  /**
   * 正整数选项归一（非法值回落缺省；0/负数视为非法）。
   * @param value 原始值。
   * @param fallback 缺省值。
   * @returns 正规化后的正整数。
   */
  private static positiveOr(value: number | undefined, fallback: number): number {
    return value !== undefined && Number.isFinite(value) && value >= 1
      ? Math.floor(value)
      : fallback;
  }
}
