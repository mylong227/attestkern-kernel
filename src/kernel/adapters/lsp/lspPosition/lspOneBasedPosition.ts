
/** LSP 的 1-based 位置（行/列均从 1 开始）。 */
export interface LspOneBasedPosition {
  /** 行号（1-based）。 */
  readonly line: number;
  /** 列号（1-based）。 */
  readonly character: number;
}
