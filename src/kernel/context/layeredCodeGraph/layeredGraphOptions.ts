
/**
 * 层化建边的可调选项。
 */
export interface LayeredGraphOptions {
  /** 单个文件最多收录多少条引用边（限流，防超大文件拉爆图）。默认 64。 */
  readonly maxRefsPerFile?: number;
  /** 是否启用跨模块加成（跨模块引用权重更高）。默认 true。 */
  readonly crossModuleBoost?: boolean;
  /** 是否启用导出性加成（导出的被调方权重更高）。默认 true。 */
  readonly exportBoost?: boolean;
  /** 引用行与宿主符号定义行的最大行距；超距视为「非该作用域」而丢弃。默认 120。 */
  readonly maxScopeSpan?: number;
}
