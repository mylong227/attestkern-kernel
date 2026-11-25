
/**
 * 行级 unified diff（无第三方依赖，diff 渲染）。
 *
 * 用 LCS 动态规划求最小编辑脚本，超大规模退化为「整体替换」以避免 O(n·m) 拖垮回合
 * （与本实现的 `diff 规模上限` 同思路，只是把超时换成确定性规模阈值）。
 */

/** 行级差异操作。 */
export type DiffOp =
  | { readonly kind: 'equal'; readonly text: string }
  | { readonly kind: 'insert'; readonly text: string }
  | { readonly kind: 'delete'; readonly text: string };
