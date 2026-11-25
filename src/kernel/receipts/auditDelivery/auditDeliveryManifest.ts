import type { AuditDeliveryPart } from "./auditDeliveryPart.ts";

/** 交付清单（`manifest.json`）。 */
export interface AuditDeliveryManifest {
  readonly kind: 'audit-delivery';
  readonly version: 1;
  /** 交付对象（decode 的返回值）的 JCS sha256（hex）——传输级完整性锚。 */
  readonly contentDigest: string;
  readonly encoding: {
    readonly gzip: boolean;
    readonly encrypted: boolean;
    /** 加密时的 KDF 参数（复核方据此零出网解密）。 */
    readonly kdf?: {
      readonly algorithm: 'scrypt';
      readonly salt: string;
      readonly N: number;
      readonly r: number;
      readonly p: number;
    };
    readonly cipher?: 'aes-256-gcm';
  };
  /** 编码后（分片前）的总字节数。 */
  readonly payloadBytes: number;
  readonly parts: readonly AuditDeliveryPart[];
}
