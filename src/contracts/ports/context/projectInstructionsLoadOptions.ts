/** 常驻指令加载选项（端口结构类型，收敛到 core 所需字段）。 */
export interface ProjectInstructionsLoadOptions {
  readonly workspaceRoot: string;
  readonly cwd?: string | undefined;
  readonly home?: string | undefined;
  readonly includeLlmsTxt?: boolean | undefined;
}
