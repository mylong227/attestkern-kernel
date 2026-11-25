import type { KeyObject } from "node:crypto";

/** EdDSA 签名器选项。 */
export interface JoseReceiptSignerOptions {
  /** 密钥标识（进入 ReceiptSignature.kid）。 */
  readonly kid: string;
  /** 私钥（可导入；缺省现场生成——测试/演示用，生产应注入受保护密钥）。 */
  readonly privateKey?: KeyObject | Uint8Array | undefined;
}
