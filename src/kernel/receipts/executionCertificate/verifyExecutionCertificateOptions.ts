import type { ExecutionCertificateReceiptBinding } from "../../../contracts/ports/receipts/executionCertificate.ts";
import type { TrustStore } from '../auditPack/trustStore.ts';

/** 复核选项。 */
export interface VerifyExecutionCertificateOptions {
  /** 信任根（kid → 公钥）；给出时签名摘要会真正验签。 */
  readonly trustStore?: TrustStore | undefined;
  /** 期望的回执绑定（可由 `ReceiptChain.summary()` 得到）；给出时比对。 */
  readonly receipt?: ExecutionCertificateReceiptBinding | undefined;
}
