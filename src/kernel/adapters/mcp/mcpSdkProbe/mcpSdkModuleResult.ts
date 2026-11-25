
/** 单条模块装载结果。 */
export interface McpSdkModuleResult {
  /** 包名或子路径（如 `@modelcontextprotocol/server/stdio`）。 */
  readonly specifier: string;
  /** 是否实载成功。 */
  readonly ok: boolean;
  /** 失败原因；成功时 undefined。 */
  readonly reason?: string | undefined;
}
