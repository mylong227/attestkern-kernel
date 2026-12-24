import { createHash } from 'node:crypto';
import type { ActionReceipt } from '../../contracts/ports/receipts/actionReceipt.ts';
import type { DisclosedReceipt } from '../../contracts/ports/receipts/disclosurePack/disclosedReceipt.ts';
import type { ExecutionCertificateReceiptBinding } from '../../contracts/ports/receipts/executionCertificate.ts';
import { EventMerkle } from './eventMerkle.ts';
import { Jcs } from '../../foundation/jcs.ts';

/** Receipt leaves have a distinct hash domain from session-event leaves. */
export class SelectiveReceiptProofs {
  public static leafHash(receipt: ActionReceipt): string {
    return createHash('sha256').update(Buffer.from([2])).update(Jcs.serialize(receipt)).digest('hex');
  }

  public static root(receipts: readonly ActionReceipt[]): string {
    return EventMerkle.rootOf(receipts.map(SelectiveReceiptProofs.leafHash));
  }

  public static build(receipts: readonly ActionReceipt[], sessionId: string): readonly DisclosedReceipt[] {
    const leaves = receipts.map(SelectiveReceiptProofs.leafHash);
    return receipts.flatMap((receipt, index) => receipt.payload.sessionId === sessionId
      ? [{ receipt, proof: EventMerkle.proveLeaf(leaves, index) }] : []);
  }

  public static verify(
    binding: ExecutionCertificateReceiptBinding | undefined,
    sessionId: string,
    disclosures: readonly DisclosedReceipt[],
  ): boolean {
    if (binding === undefined || !/^[0-9a-f]{64}$/.test(binding.merkleRoot ?? '')) return false;
    // 2026-12-12 CR2 M13：空 disclosures 是「零证明」，不得恒真——否则绑定与整包前缀复核同时被跳过。
    if (disclosures.length === 0) return false;
    const seen = new Set<number>();
    try {
      for (const { receipt, proof } of disclosures) {
        if (receipt.payload.sessionId !== sessionId || receipt.payload.issuerId !== binding.issuerId ||
            proof.eventCount !== binding.receiptCount || proof.index !== receipt.payload.seq - 1 ||
            proof.root !== binding.merkleRoot || seen.has(proof.index) ||
            !EventMerkle.verifyInclusion(SelectiveReceiptProofs.leafHash(receipt), proof)) return false;
        seen.add(proof.index);
      }
      return true;
    } catch {
      return false;
    }
  }
}
