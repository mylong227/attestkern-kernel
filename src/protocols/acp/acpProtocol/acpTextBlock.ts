
/** 文本内容块。 */
export interface AcpTextBlock {
  /** 判别字段。 */
  readonly type: 'text';
  /** 文本载荷。 */
  readonly text: string;
}
