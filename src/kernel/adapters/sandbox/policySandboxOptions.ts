/** Options for the workspace path policy and optional command policy. */
export interface PolicySandboxOptions {
  readonly workspaceRoot: string;
  readonly extraPatterns?: readonly RegExp[];
  readonly allowCommands?: boolean;
}
