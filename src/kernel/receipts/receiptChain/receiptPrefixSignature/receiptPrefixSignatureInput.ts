/** 当前磁盘前缀状态（与 {@link ReceiptPrefixSignature} 比对用）。 */
export interface ReceiptPrefixSignatureInput {
  /** 前缀条数（= 内存记账条数）。 */
  readonly count: number;
  /** 文件字节数。 */
  readonly size: number;
  /** 修改时间（毫秒）。 */
  readonly mtimeMs: number;
  /** 元数据变更时间（毫秒）。 */
  readonly ctimeMs: number;
}
