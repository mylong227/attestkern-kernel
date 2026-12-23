import type { EvidenceAnchor } from '../../../contracts/ports/receipts/evidenceAnchor.ts';
import { Shape } from '../../../foundation/shape/shape.ts';

/** EvidenceAnchor 形状的唯一守卫，供构建器与验证器共用。 */
export class EvidenceAnchorGuard {
  private static readonly ANCHOR_SHAPE = Shape.objectOf({
    kind: Shape.literal('rfc3161', 'rekor', 'ots'),
    value: Shape.matching(/\S/u),
    anchoredAt: Shape.isString,
  });

  private constructor() {}

  /**
   * @param value 外部锚数组。
   * @returns 每项形状合法时为 true；时间语义由验证器继续复核。
   */
  public static isAnchorArray(value: unknown): value is readonly EvidenceAnchor[] {
    return Shape.arrayOf(EvidenceAnchorGuard.ANCHOR_SHAPE)(value);
  }
}
