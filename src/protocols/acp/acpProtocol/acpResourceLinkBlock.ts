
/** 资源链接内容块（Agent 可自行读取）。 */
export interface AcpResourceLinkBlock {
  /** 判别字段。 */
  readonly type: 'resource_link';
  /** 资源 URI。 */
  readonly uri: string;
  /** 展示名称。 */
  readonly name: string;
  /** 可选 MIME 类型。 */
  readonly mimeType?: string | undefined;
  /** 可选描述。 */
  readonly description?: string | undefined;
}
