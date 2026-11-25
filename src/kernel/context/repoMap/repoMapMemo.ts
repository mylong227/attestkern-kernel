
import type { RepoMapMemoHit } from "./repoMapMemo/repoMapMemoHit.ts";
export type { RepoMapMemoHit } from "./repoMapMemo/repoMapMemoHit.ts";

/**
 * repo-map 结果单槽位 memo（键 = 调用指纹，另按语料实例判失效）。
 */
export class RepoMapMemo {
  /** 命中率上报回调（可缺省；缺省即不统计，行为与接入前完全一致）。 */
  private readonly onSample?: ((hit: boolean) => void) | undefined;

  /** 当前槽位：键 + 语料实例 + 结果文本。 */
  private slot: {
    readonly key: string;
    readonly corpus: object;
    readonly text: string | null;
  } | null = null;

  /** 命中次数（观测/测试用）。 */
  private hits = 0;

  /** 未命中次数（观测/测试用）。 */
  private misses = 0;

  /**
   * @param onSample 命中率上报回调：每次查询判定后调用（命中=true）。缺省即不统计。
   */
  public constructor(onSample?: (hit: boolean) => void) {
    this.onSample = onSample;
  }

  /**
   * 查表：键与语料实例都必须一致才算命中。
   * @param key 调用指纹（root + 查询 + 生效旋钮）。
   * @param corpus 本次使用的语料实例（引用比较，用于发现重新索引）。
   * @returns 命中判定与（命中时的）缓存文本。
   */
  public lookup(key: string, corpus: object): RepoMapMemoHit {
    if (this.slot !== null && this.slot.key === key && this.slot.corpus === corpus) {
      this.hits += 1;
      this.onSample?.(true);
      return { hit: true, text: this.slot.text };
    }
    this.misses += 1;
    this.onSample?.(false);
    return { hit: false, text: null };
  }

  /**
   * 写入槽位（覆盖旧槽位；`text` 允许为 `null`）。
   * @param key 调用指纹。
   * @param corpus 语料实例。
   * @param text 结果文本（`null` = 无结果）。
   * @returns 无返回值。
   */
  public store(key: string, corpus: object, text: string | null): void {
    this.slot = { key, corpus, text };
  }

  /**
   * 清空槽位（`RepoMapContextEngine.clear()` 调用，保持与语料/语义缓存同生命周期）。
   * @returns 无返回值。
   */
  public invalidate(): void {
    this.slot = null;
  }

  /**
   * 观测计数（测试与诊断用）。
   * @returns `{ hits, misses, filled }`：命中数、未命中数、槽位是否已填。
   */
  public stats(): { readonly hits: number; readonly misses: number; readonly filled: boolean } {
    return { hits: this.hits, misses: this.misses, filled: this.slot !== null };
  }
}
