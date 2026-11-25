import type { ExecutionCertificate } from "../executionCertificate.ts";
import type { DisclosedEvent } from "./disclosedEvent.ts";
import type { DisclosedReceipt } from './disclosedReceipt.ts';

/** 单个会话的披露材料。 */
export interface DisclosurePackSession {
  /** 会话 id（必须与证书及披露事件的 sessionId 一致）。 */
  readonly sessionId: string;
  /** 该会话的执行证书（Merkle 根/条数在此，签名由整包签名承担）。 */
  readonly certificate: ExecutionCertificate;
  /** 披露的子集事件（按事件下标升序、去重）。 */
  readonly disclosed: readonly DisclosedEvent[];
  /** Signed pack and certificate bind these receipt inclusion proofs. */
  readonly receiptDisclosures?: readonly DisclosedReceipt[] | undefined;
}
