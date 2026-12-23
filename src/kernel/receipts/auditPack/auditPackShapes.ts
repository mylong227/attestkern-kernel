import { Shape } from '../../../foundation/shape/shape.ts';

/**
 * 审计包复核用的声明式形状（2026-12-12 CR5 从 `AuditPacks` 拆出）。
 *
 * 拆类理由：`AuditPacks` 已到 700 行上限，而形状表是纯数据、与复核逻辑无关；
 * 放在一处便于 `verifyOne` / `isExpectationMaterial` / 对外复核入口共用同一口径。
 */
export class AuditPackShapes {
  private constructor() {}

  /** 回执签名形态（kid 指向复核方信任根；value 为 base64url）。 */
  public static readonly receiptSignatureShape = Shape.objectOf({
    alg: Shape.literal('EdDSA', 'ES256'),
    kid: Shape.isString,
    value: Shape.isString,
  });

  /** 锚定令牌形态（离线校验只核内嵌 payloadHash，见 verifyOne）。 */
  public static readonly receiptAnchorShape = Shape.objectOf({
    kind: Shape.literal('rfc3161', 'ots'),
    anchoredAt: Shape.isString,
    token: Shape.isString,
  });

  /** 回执信封形状（schema 即类型表；payload 其余字段由类型与 verifyOne 的语义复核承担）。 */
  public static readonly receiptShape = Shape.objectOf({
    payload: Shape.objectOf({
      seq: Shape.isInteger,
      previousReceiptHash: Shape.isString,
      receiptId: Shape.isString,
    }),
    signature: Shape.nullable(AuditPackShapes.receiptSignatureShape),
    anchors: Shape.arrayOf(AuditPackShapes.receiptAnchorShape),
  });

  /** 带外承诺形态（`AuditPackExpectation`）。 */
  public static readonly expectationShape = Shape.objectOf({
    receiptCount: Shape.isNonNegativeInt,
    tailHash: Shape.isString,
    issuerId: Shape.optional(Shape.isString),
  });

  /** 已签名摘要形态（`SignedReceiptSummary`，R4/p04-3：`summary`/`signature` 都必须核）。 */
  public static readonly signedSummaryShape = Shape.objectOf({
    summary: Shape.objectOf({
      issuerId: Shape.isString,
      receiptCount: Shape.isNonNegativeInt,
      tailHash: Shape.isString,
    }),
    signature: AuditPackShapes.receiptSignatureShape,
  });
}
