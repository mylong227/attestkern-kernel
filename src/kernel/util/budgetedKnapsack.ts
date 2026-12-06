
import type { KnapsackItem } from "./budgetedKnapsack/knapsackItem.ts";
export type { KnapsackItem } from "./budgetedKnapsack/knapsackItem.ts";
export type { KnapsackSelection } from "./budgetedKnapsack/knapsackSelection.ts";

import type { KnapsackSelection } from "./budgetedKnapsack/knapsackSelection.ts";

/** 0/1 背包选择器（无状态）。 */
export class BudgetedKnapsack {
  /** DP 单元上限（超过则贪心回退）。 */
  private static readonly MAX_CELLS = 5_000_000;

  /**
   * 选预算内的最优子集。
   * @param items 项。
   * @param capacity 预算（非负整数）。
   * @param atLeastOne 无任何项装得下时，是否保留价值最高的一项（可能超预算）。
   * @returns 选择结果。
   */
  public static select(
    items: readonly KnapsackItem[],
    capacity: number,
    atLeastOne = false,
  ): KnapsackSelection {
    const budget = Math.max(0, Math.floor(capacity));
    const eligible = items
      .map((item, index) => ({ item, index }))
      .filter(
        ({ item }) => Number.isFinite(item.value) && item.weight > 0 && item.weight <= budget,
      );
    if (eligible.length === 0) {
      const fallback = BudgetedKnapsack.bestSingle(items);
      return fallback === undefined
        ? { indices: [], value: 0, weight: 0 }
        : atLeastOne
          ? { indices: [fallback.index], value: fallback.item.value, weight: fallback.item.weight }
          : { indices: [], value: 0, weight: 0 };
    }
    if (eligible.length * (budget + 1) > BudgetedKnapsack.MAX_CELLS) {
      return BudgetedKnapsack.greedy(eligible, budget);
    }
    return BudgetedKnapsack.dynamic(eligible, budget, atLeastOne);
  }

  /**
   * 二维 DP + 回溯。
   * @param eligible 可装项（带原下标）。
   * @param capacity 预算。
   * @param atLeastOne 是否至少一项。
   * @returns 选择结果。
   */
  private static dynamic(
    eligible: readonly { readonly item: KnapsackItem; readonly index: number }[],
    capacity: number,
    atLeastOne: boolean,
  ): KnapsackSelection {
    const n = eligible.length;
    const width = capacity + 1;
    const dp = new Float64Array((n + 1) * width);
    for (let i = 1; i <= n; i += 1) {
      const { item } = eligible[i - 1]!;
      for (let b = 0; b <= capacity; b += 1) {
        // Float64Array 下标由循环界保证在界内，?? 0 右臂不可达。
        /* v8 ignore next 1 */
        const skip = dp[(i - 1) * width + b] ?? 0;
        const take =
          b >= item.weight
            ? (dp[(i - 1) * width + (b - item.weight)] ?? 0) + item.value
            : -Infinity;
        dp[i * width + b] = Math.max(skip, take);
      }
    }
    let bestWeight = 0;
    // 末尾行下标由 n*width 构造保证在界内。
    /* v8 ignore next 1 */
    let bestValue = dp[n * width] ?? 0;
    for (let b = 1; b <= capacity; b += 1) {
      // b <= capacity ⇒ 下标恒在界内。
      /* v8 ignore next 1 */
      const value = dp[n * width + b] ?? 0;
      if (value > bestValue) {
        bestValue = value;
        bestWeight = b;
      }
    }
    const indices: number[] = [];
    let b = bestWeight;
    for (let i = n; i >= 1; i -= 1) {
      const item = eligible[i - 1]!.item;
      // 回溯下标由 width/权重推进保证在界内。
      /* v8 ignore next 1 */
      const skip = dp[(i - 1) * width + b] ?? 0;
      /* v8 ignore next 1 */
      const current = dp[i * width + b] ?? 0;
      if (b >= item.weight && Math.abs(current - skip) > 0) {
        indices.push(eligible[i - 1]!.index);
        b -= item.weight;
      }
    }
    if (indices.length === 0 && atLeastOne) {
      const fallback = BudgetedKnapsack.bestSingle(eligible.map((entry) => entry.item));
      if (fallback !== undefined) {
        return {
          indices: [eligible[fallback.index]!.index],
          value: fallback.item.value,
          weight: fallback.item.weight,
        };
      }
    }
    return {
      indices: indices.reverse(),
      value: bestValue,
      weight: bestWeight,
    };
  }

  /**
   * 规模回退：按价值密度贪心，再尝试补齐。
   *
   * 可装项按 `weight <= capacity` 预筛过，排序后首项必然装得下，故不存在
   * 「贪心一项都没选」的 atLeastOne 兜底分支——该分支已删除（结构不可达）。
   * @param eligible 可装项。
   * @param capacity 预算。
   * @returns 选择结果。
   */
  private static greedy(
    eligible: readonly { readonly item: KnapsackItem; readonly index: number }[],
    capacity: number,
  ): KnapsackSelection {
    const sorted = [...eligible].sort(
      (a, b) =>
        b.item.value / b.item.weight - a.item.value / a.item.weight ||
        b.item.value - a.item.value ||
        a.index - b.index,
    );
    const indices: number[] = [];
    let weight = 0;
    let value = 0;
    for (const { item, index } of sorted) {
      if (weight + item.weight <= capacity) {
        indices.push(index);
        weight += item.weight;
        value += item.value;
      }
    }
    return { indices: indices.sort((a, b) => a - b), value, weight };
  }

  /**
   * 价值最高的单项。
   * @param items 项。
   * @returns 项与下标；空数组为 undefined。
   */
  private static bestSingle(
    items: readonly KnapsackItem[],
  ): { readonly item: KnapsackItem; readonly index: number } | undefined {
    let best: { item: KnapsackItem; index: number } | undefined;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item === undefined || !Number.isFinite(item.value)) continue;
      if (best === undefined || item.value > best.item.value) best = { item, index: i };
    }
    return best;
  }
}
