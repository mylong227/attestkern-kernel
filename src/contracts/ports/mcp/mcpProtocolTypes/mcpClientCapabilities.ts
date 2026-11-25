
/**
 * @beta
 * MCP 客户端能力声明（2026-07-28 每请求 `_meta` 携带）。
 *
 * 只建模本仓会**消费**的位：MRTR 的 `elicitation`/`sampling`/`roots`，以及扩展协商位。
 * 未声明的能力不得据此假设（规范：服务端 MUST NOT 依赖客户端未声明的能力）。
 */
export interface McpClientCapabilities {
  /** 客户端支持 `roots/list`（MRTR 输入请求类型）。 */
  readonly roots?: Readonly<Record<string, unknown>>;
  /** 客户端支持 `sampling/createMessage`（MRTR）。 */
  readonly sampling?: Readonly<Record<string, unknown>>;
  /** 客户端支持 `elicitation/create`（MRTR）。 */
  readonly elicitation?: Readonly<Record<string, unknown>>;
  /** 客户端支持的扩展。 */
  readonly extensions?: Readonly<Record<string, unknown>>;
}
