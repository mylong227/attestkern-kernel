
/** serve 启动结果（选择模式、实际协议版本与原因，供 CLI 与单测断言）。 */
export interface McpServeResult {
  /** 实际生效的实现：`sdk`（官方适配器）、`custom-v2`（内置双栈）或 `fallback`（SDK 不可用）。 */
  readonly mode: 'sdk' | 'custom-v2' | 'fallback';
  /** 判断依据（版本号或回落原因，人类可读）。 */
  readonly detail: string;
  /** **实际宣称**服务的协议版本列表（不夸大）。 */
  readonly protocolVersions: readonly string[];
}
