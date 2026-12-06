
import type { TokenCountCacheStats } from "./tokenCountCache/tokenCountCacheStats.ts";
export type { TokenCountCacheStats } from "./tokenCountCache/tokenCountCacheStats.ts";

/** 文本 → token 数的有界 LRU 缓存。 */
export class TokenCountCache {
  /** 条目表：Map 的插入顺序即 LRU 顺序（队首最旧）。 */
  private readonly entries = new Map<string, number>();

  /** 命中计数（观测/测试用）。 */
  private hits = 0;

  /** 未命中计数（观测/测试用）。 */
  private misses = 0;

  /**
   * @param maxEntries 最多保留的条目数（≤0 表示禁用缓存，行为等价于每次重算）。
   */
  public constructor(private readonly maxEntries = 512) {}

  /**
   * 取缓存计数；命中时把该条目移到队尾（最近使用）。
   * @param text 待查文本。
   * @returns 缓存的 token 数；未命中为 `undefined`。
   */
  public get(text: string): number | undefined {
    if (this.maxEntries <= 0) {
      this.misses += 1; // 禁用也要如实计数，否则观测面看起来「零访问」而非「未启用缓存」
      return undefined;
    }
    const cached = this.entries.get(text);
    if (cached === undefined) {
      this.misses += 1;
      return undefined;
    }
    // 续命：删了再插即移到队尾（Map 保序）。
    this.entries.delete(text);
    this.entries.set(text, cached);
    this.hits += 1;
    return cached;
  }

  /**
   * 写入缓存；超出上限时逐出队首（最久未使用）。
   * @param text 文本（键）。
   * @param tokens token 数。
   * @returns 无返回值。
   */
  public set(text: string, tokens: number): void {
    if (this.maxEntries <= 0) {
      return;
    }
    if (this.entries.has(text)) {
      this.entries.delete(text);
    }
    this.entries.set(text, tokens);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      // 循环条件保证 entries 非空 ⇒ 迭代器必有值，`done` 分支不可达（类型收口）。
      /* v8 ignore next 1 */
      if (oldest.done === true) return;
      this.entries.delete(oldest.value);
    }
  }

  /**
   * 某文本是否在缓存里（测试用；**不改动** LRU 顺序）。
   * @param text 待查文本。
   * @returns 在缓存中返回 true。
   */
  public has(text: string): boolean {
    return this.entries.has(text);
  }

  /**
   * 当前条目数。
   * @returns 条目数。
   */
  public size(): number {
    return this.entries.size;
  }

  /**
   * 观测计数。
   * @returns `{ hits, misses, size }`。
   */
  public stats(): TokenCountCacheStats {
    return { hits: this.hits, misses: this.misses, size: this.entries.size };
  }

  /**
   * 清空缓存与计数。
   * @returns 无返回值。
   */
  public clear(): void {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
  }
}
