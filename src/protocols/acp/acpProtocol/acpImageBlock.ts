
/** 图片内容块。 */
export interface AcpImageBlock {
  /** 判别字段。 */
  readonly type: 'image';
  /** base64 编码的媒体数据。 */
  readonly data: string;
  /** MIME 类型。 */
  readonly mimeType: string;
  /** 可选 URI。 */
  readonly uri?: string | undefined;
}
