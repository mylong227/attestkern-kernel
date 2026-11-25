
/** 实现信息（clientInfo / agentInfo）。 */
export interface AcpImplementation {
  /** 程序化名称（如 `omniharness`）。 */
  readonly name: string;
  /** 面向用户的标题。 */
  readonly title?: string | undefined;
  /** 版本号。 */
  readonly version?: string | undefined;
}
