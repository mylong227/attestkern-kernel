
/** 编码选项（交付物生成）。 */
export interface AuditDeliveryOptions {
  /** gzip 压缩（缺省开）：JSON 事件流典型压缩比 ~90%。 */
  readonly gzip?: boolean;
  /** 口令（提供即加密）：scrypt 派生密钥 + AES-256-GCM 认证加密。 */
  readonly passphrase?: string;
  /** 分片字节上限（提供即分片）：每片独立 sha256，单片损坏可定位、可并行传输。 */
  readonly shardBytes?: number;
}
