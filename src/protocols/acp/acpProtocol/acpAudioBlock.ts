
/** 音频内容块。 */
export interface AcpAudioBlock {
  /** 判别字段。 */
  readonly type: 'audio';
  /** base64 编码的媒体数据。 */
  readonly data: string;
  /** MIME 类型。 */
  readonly mimeType: string;
}
