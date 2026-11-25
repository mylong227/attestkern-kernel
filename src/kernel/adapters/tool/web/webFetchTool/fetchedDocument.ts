
/** 抓取到的原始响应。 */
export interface FetchedDocument {
  /** HTTP 状态码。 */
  readonly status: number;
  /** `content-type` 头（缺省为空串）。 */
  readonly contentType: string;
  /** 响应体文本（已按字节上限截断）。 */
  readonly body: string;
  /** 是否因超出字节上限被截断。 */
  readonly truncated: boolean;
  /** 原始字节（PDF 等二进制正文需要；文本路径可不带）。 */
  readonly bytes?: Buffer | undefined;
}
