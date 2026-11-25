
/** 解析后的选项（所有字段均已填充默认值）。 */
export interface ResolvedOptions {
  readonly maxRefsPerFile: number;
  readonly crossModuleBoost: boolean;
  readonly exportBoost: boolean;
  readonly maxScopeSpan: number;
}
