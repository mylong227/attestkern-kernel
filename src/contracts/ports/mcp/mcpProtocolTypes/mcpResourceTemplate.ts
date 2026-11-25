
/**
 * @beta
 * 资源模板描述（`resources/templates/list` 返回项）。
 */
export interface McpResourceTemplate {
  /** RFC 6570 URI 模板。 */
  readonly uriTemplate: string;
  /** 模板名。 */
  readonly name: string;
  /** 模板说明。 */
  readonly description?: string;
  /** 所有匹配资源的 MIME 类型（类型一致时才给）。 */
  readonly mimeType?: string;
}
