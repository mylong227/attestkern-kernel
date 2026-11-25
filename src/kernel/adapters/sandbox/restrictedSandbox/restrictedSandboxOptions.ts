
/** 受限沙箱选项（G4：restricted profile = 强化策略后端）。 */
export interface RestrictedSandboxOptions {
  /** 工作区根目录（路径白名单基准）。 */
  readonly workspaceRoot: string;
  /** 额外危险模式（合并进默认危险命令集）。 */
  readonly extraPatterns?: readonly RegExp[];
}
