import type { SignedDisclosurePack } from '../../../contracts/ports/receipts/disclosurePack/signedDisclosurePack.ts';

/** 选择性披露包导出结果（M18：子集事件 + 包含证明 + 必需回执前缀）。 */
export interface AttestKernelDisclosurePack {
  readonly directory: string;
  readonly packPath: string;
  readonly trustPath: string;
  /** 披露包摘要（JCS SHA-256；可放公告/锚定）。 */
  readonly digestPath: string;
  readonly digest: string;
  /** 已签名包（`verifyDisclosurePack(signed, {trustStore})` 可直接复核）。 */
  readonly signed: SignedDisclosurePack;
}
