
/**
 * @beta
 * MCP 服务端能力声明（2026-07-28：tools/resources/prompts 的 `listChanged`/`subscribe`
 * 子能力 + 官方扩展协商位 `extensions`）。
 */
export interface McpCapabilities {
  readonly completions?: Readonly<Record<string, never>>;
  /** 工具能力；`listChanged` 表示服务端会发 `notifications/tools/list_changed`。 */
  readonly tools?: { readonly listChanged?: boolean };
  /** 资源能力；`subscribe`/`listChanged` 对应 `subscriptions/listen` 的两类资源通知。 */
  readonly resources?: { readonly subscribe?: boolean; readonly listChanged?: boolean };
  /** 提示模板能力；`listChanged` 表示会发 `notifications/prompts/list_changed`。 */
  readonly prompts?: { readonly listChanged?: boolean };
  /**
   * 扩展协商位：扩展标识 → 该扩展的 settings 对象（空对象表示支持且无额外设置）。
   * 键名遵循 `_meta` 命名规则（必须带前缀），本仓只声明真正实现的扩展。
   */
  readonly extensions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}
