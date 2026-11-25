import type { SymbolKind } from "./symbolKind.ts";

/** 单个抽取出的符号节点。 */
export interface SymbolNode {
  /** 相对仓库根的路径。 */
  readonly file: string;
  /** 1-based 行号。 */
  readonly line: number;
  readonly kind: SymbolKind;
  readonly name: string;
  /** 紧凑签名（首行截取到一定长度）。 */
  readonly signature: string;
}
