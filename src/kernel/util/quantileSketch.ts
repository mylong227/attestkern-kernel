
import { KernelTexts } from './kernelTexts.ts';/**
 * 流式分位数草图（Greenwald–Khanna 全量实现，GK01）。
 *
 * ## 为什么不用「保存全部样本再排序」
 *
 * 长运行服务会产生几十万次回合/工具调用。保存全部样本再排序是 O(n) 内存 + O(n log n)，
 * 而观测只需要 p50/p95/p99。GK 草图用 **O(ε⁻¹ · log(εn))** 个有序元组做流式近似。
 *
 * ## 算法与严格界（GK01，SIGMOD 2001）
 *
 * 元组 `(v, g, Δ)` 按值升序维护，`Σg = n`（样本总数）：
 * - `r_min(i) = Σ_{j≤i} g_j`，`r_max(i) = r_min(i) + Δ_i`；
 * - **不变式**：`max_i (g_i + Δ_i) ≤ max(1, ⌊2εn⌋)`——由两条规则共同维持：
 *   1. **摆动余量插入**：中间插入的新元组 `Δ = g_后继 + Δ_后继 − 1`（继承后继的
 *      r_max 容量，`g+Δ` 不增）；新最小/最大插 `Δ = 0`；
 *   2. **压缩合并封顶**：仅当 `g_j + … + g_i + Δ_i ≤ ⌊2εn⌋` 时把区间 `[j..i]`
 *      合并为 `(v_i, Σg, Δ_i)`（Δ 永不改写，g 累加）。
 * - 由 GK01 Proposition 1 / Corollary 1：对任意查询秩 `r`，返回值的真实秩与 `r`
 *   之差 ≤ `⌊εn⌋`——**确定性**保证（无随机性、无分布假设），与 [MATH.md](../../docs/MATH.md)
 *   的可复算纪律同构。属性判据按三族流（单调 / 随机 / 对抗）对照拍（全量排序）逐秩钉死。
 *
 * ## 压缩节奏
 *
 * 每 `⌊1/(2ε)⌋` 次插入跑一轮删除阶段（GK01 摊销调度）；节奏只影响元组数（空间），
 * 不影响正确性——不变式在任意时刻都成立。
 *
 * ## 合并（merge）：不支持（诚实边界，2026-11-11 属性判据证伪）
 *
 * g 是**秩空间记账**而非「该值的样本数」：一张草图的元组即使值更大，其 g 跨度也
 * 可能覆盖更小的值（值锚点 ≠ 秩跨度边界）。按值拉链后 r_min/r_max 无法跨草图重算
 * （containment 必破，实测秩误差 60+ 秩）；按 g 加权重插把跨度内的分布塞到锚点值上，
 * 同样扭曲中间值的真实秩；保守并集会造出 `g+Δ > 2εn` 的宽元组，破坏查询推导前提。
 * 跨草图聚合的正确路径：**原始流重放**（调用方持有数据源时逐条 insert），或先证明
 * 再实现的形式化并集算法（留作后续研究）。
 *
 * @maturity L2 — GK01 全量（摆动余量插入 / 摊销压缩 / 严格查询），ε·n 秩误差界由属性判据对拍钉死；merge 已证伪两种直觉做法，不支持（恢复路径见「合并」节）
 * @maturityEvidence tests/property/gkQuantile.property.test.ts
 */

/** 一个有序元组。 */
interface QuantileTuple {
  /** 值。 */
  readonly v: number;
  /** 秩下界跨度（压缩时累加，永不改写 Δ）。 */
  g: number;
  /** 该元组能吸收的最大误差（r_max − r_min）。 */
  readonly delta: number;
}

/** Greenwald–Khanna 分位数草图。 */
export class QuantileSketch {
  /** 有序元组（按 v 升序；Δ 恒 ≥ 0）。 */
  private readonly tuples: QuantileTuple[] = [];
  /** 样本总数（= Σg）。 */
  private count = 0;
  /** 目标相对误差（0,1）。 */
  private readonly epsilon: number;
  /** 压缩节奏：每 interval 次插入跑一轮删除阶段（GK01 摊销调度）。 */
  private readonly compressInterval: number;

  /**
   * @param epsilon 相对误差（缺省 0.01 = 1%）。
   */
  public constructor(epsilon = 0.01) {
    if (!(epsilon > 0 && epsilon < 1)) throw new Error(KernelTexts.get('quantileSketch.constructor.error.1'));
    this.epsilon = epsilon;
    this.compressInterval = Math.max(1, Math.floor(1 / (2 * epsilon)));
  }

  /**
   * 插入一个样本。
   *
   * 新最小/最大插 `(v,1,0)`；中间插继承后继的摆动余量 `Δ = g_后继 + Δ_后继 − 1`——
   * 新元组的 `g+Δ` 等于后继原值，`max(g+Δ)` 不增，严格界由此保持。
   * @param value 样本值（非有限值忽略）。
   * @returns 无返回值。
   */
  public insert(value: number): void {
    if (!Number.isFinite(value)) return;
    if (this.tuples.length === 0) {
      this.tuples.push({ v: value, g: 1, delta: 0 });
      this.count = 1;
      return;
    }
    const first = this.tuples[0]!;
    const last = this.tuples[this.tuples.length - 1]!;
    if (value < first.v) {
      this.tuples.unshift({ v: value, g: 1, delta: 0 });
    } else if (value > last.v) {
      this.tuples.push({ v: value, g: 1, delta: 0 });
    } else {
      const pos = this.lowerBound(value);
      const successor = this.tuples[pos]!;
      const delta = successor.g + successor.delta - 1;
      this.tuples.splice(pos, 0, { v: value, g: 1, delta });
    }
    this.count += 1;
    if (this.count % this.compressInterval === 0) this.compress();
  }

  /**
   * 查询分位数（0..1）。
   *
   * 返回值满足：其真实秩（升序位置）与请求秩 `⌈q·n⌉` 之差 ≤ `⌊εn⌋`。
   * @param q 分位数（0 = 最小，1 = 最大；越界夹取）。
   * @returns 近似分位数；无样本时为 NaN。
   */
  public quantile(q: number): number {
    if (this.count === 0) return Number.NaN;
    const clamped = Math.min(1, Math.max(0, q));
    const rank = Math.min(this.count, Math.max(1, Math.ceil(clamped * this.count)));
    const errorBudget = Math.floor(this.epsilon * this.count);
    if (rank >= this.count - errorBudget) {
      return this.tuples[this.tuples.length - 1]!.v;
    }
    // 找最小的 j 使 r_max(v_j) > r + e，返回 v_{j−1}（GK01 查询；下标 0 的 Δ 恒为 0，
    // r_max(v_0)=1 ≤ r+e，故 j ≥ 1，v_{j−1} 必存在——末位兜底仅为防御）。
    let cumulative = 0;
    for (let index = 0; index < this.tuples.length; index++) {
      const tuple = this.tuples[index]!;
      cumulative += tuple.g;
      if (cumulative + tuple.delta > rank + errorBudget) {
        return index === 0 ? tuple.v : this.tuples[index - 1]!.v;
      }
    }
    return this.tuples[this.tuples.length - 1]!.v;
  }

  /**
   * 第一个 ≥ value 的下标。

  /**
   * 当前样本数。
   * @returns 样本数。
   */
  public size(): number {
    return this.count;
  }

  /**
   * 草图元组数（内存上界观测；理论口径 O(ε⁻¹·log(εn))）。
   * @returns 元组数。
   */
  public centroidCount(): number {
    return this.tuples.length;
  }

  /**
   * 清空。
   * @returns 无返回值。
   */
  public clear(): void {
    this.tuples.length = 0;
    this.count = 0;
  }

  /**
   * 第一个 ≥ value 的下标。
   * @param value 值。
   * @returns 下标。
   */
  private lowerBound(value: number): number {
    let low = 0;
    let high = this.tuples.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((this.tuples[mid]?.v ?? Number.POSITIVE_INFINITY) < value) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /**
   * 压缩（GK01 删除阶段，右向左最大区间合并）。
   *
   * 以 i 为锚，向左吸收 g 使 `g_j + … + g_i + Δ_i ≤ ⌊2εn⌋`；吸收区间合并为
   * `(v_i, Σg, Δ_i)`——Δ 永不改写，合并后 `g+Δ` 封顶在 `⌊2εn⌋`，不变式保持。
   * 下标 0（当前最小）永不吸收；末元组（当前最大）永远是锚。
   * @returns 无返回值。
   */
  private compress(): void {
    const threshold = Math.floor(2 * this.epsilon * this.count);
    // 右向左收集保留元组（下标 0 永不吸收、永不作锚），再整体倒序回填升序。
    const kept: QuantileTuple[] = [];
    let anchor = this.tuples.length - 1;
    while (anchor >= 1) {
      const anchorTuple = this.tuples[anchor]!;
      let sum = anchorTuple.g + anchorTuple.delta;
      let left = anchor - 1;
      while (left >= 1 && sum + (this.tuples[left]?.g ?? 0) <= threshold) {
        sum += this.tuples[left]!.g;
        left -= 1;
      }
      kept.push({ v: anchorTuple.v, g: sum - anchorTuple.delta, delta: anchorTuple.delta });
      anchor = left;
    }
    kept.push(this.tuples[0]!);
    kept.reverse();
    this.tuples.length = 0;
    this.tuples.push(...kept);
  }
}
