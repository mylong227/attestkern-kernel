import type { Rfc3161Problem } from "./rfc3161Problem.ts";
import type { Rfc3161VerdictStatus } from "./rfc3161VerdictStatus.ts";

/** 结论草稿（构造公开 verdict 前的内部形态，便于统一处理可选字段）。 */
export interface VerdictDraft {
  readonly status: Rfc3161VerdictStatus;
  readonly statusName: string;
  readonly imprintMatched: boolean;
  readonly signatureChecked: boolean;
  readonly signatureVerified: boolean;
  /** 链校验事实（缺省 false；只有链形态会置位）。 */
  readonly chainChecked?: boolean;
  readonly chainTrusted?: boolean;
  readonly genTime: string | undefined;
  readonly signerFingerprint: string | undefined;
  readonly hashAlgorithmOid: string | undefined;
  readonly nonce?: string | undefined;
  readonly nonceChecked?: boolean | undefined;
  readonly nonceMatched?: boolean | undefined;
  readonly genTimeAgeMs?: number | undefined;
  readonly genTimePrecisionMs?: number | undefined;
  readonly revocationChecked?: boolean | undefined;
  readonly revoked?: boolean | undefined;
  readonly problems: readonly Rfc3161Problem[];
}
