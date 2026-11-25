
/**
 * @beta
 * 文本编解码器：把明文文本转换为可落盘的字符串（如加密）。
 */
export interface TextCodec {
  /** 编码（加密/转义）为可落盘字符串。 */
  encode(text: string): string;
  /** 解码（解密/还原）回明文。 */
  decode(text: string): string;
}
