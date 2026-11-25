import type { ActionReceipt } from '../actionReceipt.ts';
import type { MerkleInclusionProof } from '../executionCertificate.ts';

export interface DisclosedReceipt {
  readonly receipt: ActionReceipt;
  readonly proof: MerkleInclusionProof;
}
