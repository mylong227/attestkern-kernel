
/** 符号种类。 */
export type SymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'const'
  | 'method'
  /** import / from-import 声明（Python 路专用）：模块名进符号索引，拓宽候选池。 */
  | 'import';
