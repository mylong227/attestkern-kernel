import type { Rfc3161TrustInput } from "../anchors/rfc3161Verifier.ts";
import type { TrustStore } from '../auditPack/trustStore.ts';
import type { AuditBundleExpectation } from "./auditBundleExpectation.ts";
import type { EvidenceAnchor } from "../../../contracts/ports/receipts/evidenceAnchor.ts";
import type { EvidencePolicy } from "../../../contracts/ports/receipts/evidencePolicy.ts";

/** 复核选项。 */
export interface VerifyAuditBundleOptions {
  /** 信任根（kid → 公钥）；给出时整包/证书/回执的签名材料会被真正验签。 */
  readonly trustStore?: TrustStore | undefined;
  /** 可选**带外**承诺（2026-11-08 审计 P1）：来自复核方信任的通道，而非包内自洽值。 */
  readonly expected?: AuditBundleExpectation | undefined;
  /**
   * RFC3161 锚定的信任输入（可选，2026-11-08 巡检 §5.3）：给出时包内回执的锚定令牌会被
   * 真正验签（messageImprint + CMS 签名）；不给时锚定结论为 `ANCHOR_UNTRUSTED`（不谎称已验证）。
   */
  readonly anchorTrust?: Rfc3161TrustInput | undefined;
  readonly evidencePolicy?: EvidencePolicy | undefined;
  readonly verifyEvidence?: ((signerId: string, bytes: Uint8Array, signature: Uint8Array) => boolean) | undefined;
  readonly verifyEvidenceAnchor?: ((anchor: EvidenceAnchor, payloadHash: string) => boolean) | undefined;
  /** 严格证据策略：缺证据信封即 `EVIDENCE_MISSING`，不得静默通过。 */
  readonly requireEvidence?: boolean | undefined;
  /** 证据签名者公钥表（signerId → SPKI PEM / ssh-ed25519）；给出时无需外部回调。 */
  readonly evidenceTrustStore?: Readonly<Record<string, string>> | undefined;
}
