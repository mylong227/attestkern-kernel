
/** 单个分片描述（manifest 内）。 */
export interface AuditDeliveryPart {
  /** 分片文件名（固定模式 `part-00001.bin`…）。 */
  readonly name: string;
  /** 分片内容 sha256（hex）。 */
  readonly sha256: string;
  /** 分片字节数。 */
  readonly bytes: number;
}
