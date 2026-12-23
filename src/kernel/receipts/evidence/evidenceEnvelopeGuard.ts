import type { EvidenceAnchor } from '../../../contracts/ports/receipts/evidenceAnchor.ts';
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { EvidenceAnchorGuard } from './evidenceAnchorGuard.ts';
import { InTotoStatements } from './inTotoStatements.ts';

/** EvidenceEnvelope 的唯一运行时形状守卫，供验证与批量锚定复用。 */
export class EvidenceEnvelopeGuard {
  private static readonly SHAPE = Shape.objectOf({
    version: Shape.isNumber,
    payloadType: Shape.literal(InTotoStatements.PAYLOAD_TYPE),
    payload: Shape.isString,
    payloadHash: Shape.isString,
    signerId: Shape.matching(/\S/u),
    signature: Shape.isString,
    anchors: (value: unknown): value is readonly EvidenceAnchor[] =>
      EvidenceAnchorGuard.isAnchorArray(value),
  });

  private constructor() {}

  /** @param value 外部 JSON；所有结构与锚形状均合法时为 true。 */
  public static isEnvelope(value: unknown): value is EvidenceEnvelope {
    return EvidenceEnvelopeGuard.SHAPE(value);
  }
}
