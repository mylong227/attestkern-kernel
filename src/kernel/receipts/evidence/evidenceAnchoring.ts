import type { EvidenceAnchorBatchResult } from '../../../contracts/ports/receipts/evidenceAnchorBatchResult.ts';
import type { EvidenceAnchorReceipt } from '../../../contracts/ports/receipts/evidenceAnchorReceipt.ts';
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';
import type { TransparencyAnchorPort } from '../../../contracts/ports/receipts/transparencyAnchorPort.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { EvidenceAnchorGuard } from './evidenceAnchorGuard.ts';
import { EvidenceEnvelopeGuard } from './evidenceEnvelopeGuard.ts';

/** 可选批量锚定编排：成功才合并锚，端口失败不阻断主流程并显式报告未锚定摘要。 */
export class EvidenceAnchoring {
  private static readonly HASH = /^[a-f0-9]{64}$/u;

  private constructor() {}

  /**
   * 将一批信封的 payloadHash 批量提交给透明日志端口，并合并经验证形状/时间的返回锚。
   * @param port 外部批量锚端口。
   * @param envelopes 待增强信封（不会被原地修改）。
   * @returns 合并后的不可变信封列表及未锚定摘要。
   */
  public static async attach(
    port: TransparencyAnchorPort,
    envelopes: readonly EvidenceEnvelope[],
  ): Promise<EvidenceAnchorBatchResult> {
    const rawEnvelopes: unknown = envelopes;
    if (!Array.isArray(rawEnvelopes) ||
        !rawEnvelopes.every((envelope) =>
          EvidenceEnvelopeGuard.isEnvelope(envelope) && EvidenceAnchoring.HASH.test(envelope.payloadHash))) {
      return {
        envelopes: [],
        anchoredPayloadHashes: [],
        unanchoredPayloadHashes: [],
        rejectedReceipts: 0,
        problems: ['INVALID_ENVELOPES'],
      };
    }
    const requested = [...new Set(envelopes.map((envelope) => envelope.payloadHash))];
    const allowed = new Set(requested);
    let receipts: readonly EvidenceAnchorReceipt[];
    try {
      receipts = await port.anchor(requested);
    } catch {
      return {
        envelopes,
        anchoredPayloadHashes: requested.filter((hash) =>
          envelopes.some((envelope) =>
            envelope.payloadHash === hash && EvidenceAnchoring.hasUsableAnchors(envelope))),
        unanchoredPayloadHashes: requested.filter((hash) =>
          !envelopes.some((envelope) =>
            envelope.payloadHash === hash && EvidenceAnchoring.hasUsableAnchors(envelope))),
        rejectedReceipts: 0,
        problems: ['ANCHOR_PORT_FAILED'],
      };
    }
    const extraByHash = new Map<string, EvidenceAnchorReceipt['anchors'][number][]>();
    let rejectedReceipts = 0;
    if (!Array.isArray(receipts)) {
      return {
        envelopes,
        anchoredPayloadHashes: [],
        unanchoredPayloadHashes: requested,
        rejectedReceipts: 1,
        problems: ['ANCHOR_PORT_MALFORMED'],
      };
    }
    for (const receipt of receipts) {
      if (!Shape.isObject(receipt) || typeof receipt['payloadHash'] !== 'string' ||
          !EvidenceAnchoring.HASH.test(receipt['payloadHash']) || !allowed.has(receipt['payloadHash']) ||
          !EvidenceAnchorGuard.isAnchorArray(receipt['anchors']) ||
          receipt['anchors'].length === 0 ||
          receipt['anchors'].some((anchor) => !Number.isFinite(Date.parse(anchor.anchoredAt)))) {
        rejectedReceipts += 1;
        continue;
      }
      const hash = receipt['payloadHash'];
      const current = extraByHash.get(hash) ?? [];
      for (const anchor of receipt['anchors']) {
        if (!current.some((existing) =>
          existing.kind === anchor.kind && existing.value === anchor.value && existing.anchoredAt === anchor.anchoredAt)) {
          current.push(anchor);
        }
      }
      extraByHash.set(hash, current);
    }
    const anchoredPayloadHashes: string[] = [];
    const unanchoredPayloadHashes: string[] = [];
    const updated = envelopes.map((envelope) => {
      const extra = extraByHash.get(envelope.payloadHash) ?? [];
      const updated = extra.length === 0
        ? envelope
        : { ...envelope, anchors: [...envelope.anchors, ...extra] };
      if (EvidenceAnchoring.hasUsableAnchors(updated)) anchoredPayloadHashes.push(envelope.payloadHash);
      else unanchoredPayloadHashes.push(envelope.payloadHash);
      return updated;
    });
    return {
      envelopes: updated,
      anchoredPayloadHashes: [...new Set(anchoredPayloadHashes)],
      unanchoredPayloadHashes: [...new Set(unanchoredPayloadHashes)],
      rejectedReceipts,
      problems: rejectedReceipts > 0 ? ['ANCHOR_RECEIPT_REJECTED'] : [],
    };
  }

  /** 只有存在锚且全部锚时间合法时才报告为 anchored（与 EvidenceVerifier 同口径）。 */
  private static hasUsableAnchors(envelope: EvidenceEnvelope): boolean {
    return envelope.anchors.length > 0 &&
      envelope.anchors.every((anchor) => Number.isFinite(Date.parse(anchor.anchoredAt)));
  }
}
