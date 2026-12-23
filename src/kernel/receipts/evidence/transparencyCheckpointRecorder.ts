import type { EvidenceAnchorReceipt } from '../../../contracts/ports/receipts/evidenceAnchorReceipt.ts';
import type { ReceiptChainPort } from '../../../contracts/ports/receipts/receiptChainPort.ts';
import { Shape } from '../../../foundation/shape/shape.ts';

/**
 * 透明锚回写（P0-A）：把批量锚定成功的 Rekor/SCITT 证明写成回执链上的
 * `transparency_checkpoint` 事件，使"外部日志已记录"成为线性链的一部分。
 *
 * 只写结构合法的证明；远端返回不可解析时跳过（不伪造锚点、不阻断主流程）。
 */
export class TransparencyCheckpointRecorder {
  private static readonly CHECKPOINT = Shape.objectOf({
    log: Shape.matching(/\S/u),
    logIndex: Shape.isNonNegativeInt,
    checkpointHash: Shape.matching(/^[a-f0-9]{64}$/u),
  });

  private constructor() {}

  /**
   * @returns 实际写入的 checkpoint 事件数。
   */
  public static async record(
    chain: ReceiptChainPort,
    sessionId: string,
    receipts: readonly EvidenceAnchorReceipt[],
  ): Promise<number> {
    if (!Array.isArray(receipts) || sessionId.trim() === '') return 0;
    let written = 0;
    for (const receipt of receipts) {
      if (!Array.isArray(receipt.anchors)) continue;
      for (const anchor of receipt.anchors) {
        if (anchor?.kind !== 'rekor') continue;
        const checkpoint = TransparencyCheckpointRecorder.parse(anchor.value);
        if (checkpoint === undefined) continue;
        await chain.append({
          sessionId,
          action: { kind: 'transparency_checkpoint', ...checkpoint },
        });
        written += 1;
      }
    }
    return written;
  }

  /** anchor.value 约定为 JCS/JSON 序列化的 checkpoint 摘要；非法即跳过。 */
  private static parse(value: string): {
    readonly log: string;
    readonly logIndex: number;
    readonly checkpointHash: string;
  } | undefined {
    if (typeof value !== 'string' || value.trim() === '') return undefined;
    try {
      const parsed: unknown = JSON.parse(value);
      return Shape.isObject(parsed) && TransparencyCheckpointRecorder.CHECKPOINT(parsed)
        ? parsed
        : undefined;
    } catch {
      return undefined;
    }
  }
}
