/** 常驻指令加载结果（端口结构类型，避免 contracts 反向依赖 kernel 内部 DTO）。 */
export interface ProjectInstructionsLoadResult {
  readonly content: string;
  readonly sources: readonly string[];
  readonly truncated: boolean;
}
