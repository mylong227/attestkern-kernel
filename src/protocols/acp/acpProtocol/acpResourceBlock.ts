
/** 内嵌资源内容块。 */
export interface AcpResourceBlock {
  /** 判别字段。 */
  readonly type: 'resource';
  /** 资源内容（文本或二进制）。 */
  readonly resource: {
    readonly uri: string;
    readonly mimeType?: string | undefined;
    readonly text?: string | undefined;
    readonly blob?: string | undefined;
  };
}
