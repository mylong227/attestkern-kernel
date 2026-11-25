import type { SymbolNode } from "../repoMap/repoMap.ts";
import type { NodeLayer } from "./nodeLayer.ts";
import type { ResolvedOptions } from "./resolvedOptions.ts";

/** 建边所需的预计算索引（避免在多重循环里重复传递散参数）。 */
export interface EdgeBuildContext {
  /** 符号节点序列（下标即符号 id）。 */
  readonly syms: readonly SymbolNode[];
  /** 与 `syms` 等长的层坐标数组。 */
  readonly layers: readonly NodeLayer[];
  /** 符号名 → 符号 id 列表（引用名解析用）。 */
  readonly nameToIds: ReadonlyMap<string, number[]>;
  /** 文件 → 该文件内符号 id（按行号升序）。 */
  readonly byFile: ReadonlyMap<string, number[]>;
  /** 符号名的文档频率（含该名的文件数）。 */
  readonly df: ReadonlyMap<string, number>;
  /** 已填充默认值的选项。 */
  readonly opt: ResolvedOptions;
}
