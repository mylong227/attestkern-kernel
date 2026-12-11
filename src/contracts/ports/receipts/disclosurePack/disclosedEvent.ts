import type { SessionEvent } from '../../runtime/event/sessionEvent.ts';
import type { MerkleInclusionProof } from "../executionCertificate.ts";

/** 单条披露事件：事件本体 + 它在证书 Merkle 树中的包含证明。 */
export interface DisclosedEvent {
  /** 披露的事件（完整内容）。 */
  readonly event: SessionEvent;
  /** 该事件对证书 `eventRoot` 的包含证明。 */
  readonly proof: MerkleInclusionProof;
}
