
/**
 * 符号在边上的**层坐标**（调用方与被调方共用同一组坐标维度）。
 */
export interface NodeLayer {
  /** 形参个数（顶层逗号 + 1；无参数列表记 0）。 */
  readonly arity: number;
  /** 是否对外导出（`export` 关键字）。 */
  readonly exported: boolean;
  /** 所属模块：文件的一级目录；根目录下的文件记 `'.'`。 */
  readonly module: string;
  /** 定义行的缩进空格数，用于作用域归属判定。 */
  readonly indent: number;
}
