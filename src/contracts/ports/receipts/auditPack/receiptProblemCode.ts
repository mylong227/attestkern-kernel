
/** 复核问题码（机读）。 */
export type ReceiptProblemCode =
  | 'CHAIN_BREAK'
  | 'SEQ_GAP'
  | 'PAYLOAD_HASH_MISMATCH'
  | 'NOT_CANONICAL'
  | 'SIGNATURE_INVALID'
  | 'UNPROVEN_ORIGIN'
  | 'NOT_ANCHORED'
  | 'ANCHOR_MISMATCH'
  /**
   * 锚定存在但**未被验证**（历史上用于「令牌内嵌哈希但无 CMS 验签器」；现在仅保留给
   * 没有验签器的锚类型（如 `ots`），或旧版复核器产出的问题流）。
   *
   * 2026-11-08 审计 P2：旧实现把「token 字节里包含 digest」当成 `anchored:true`，于是
   * `token = base64(digest)` 这种伪造令牌即可判合规；现在把「解析出的 imprint 匹配」
   * 与「CMS 签名被验证」分开，后者才是 `anchored` 的唯一依据。
   */
  | 'ANCHOR_UNVERIFIED'
  /** 锚令牌不是可解析的 RFC 3161 TimeStampResp/CMS（伪造、截断、非 DER…）——fail-closed。 */
  | 'ANCHOR_MALFORMED'
  /** TSTInfo.messageImprint ≠ 本回执载荷摘要（换锚/错配/载荷被改）。 */
  | 'ANCHOR_IMPRINT_MISMATCH'
  /** CMS 签名在给定 TSA 信任输入下验证失败（eContent/signedAttrs 被改或密钥不符）。 */
  | 'ANCHOR_SIGNATURE_INVALID'
  /** 有合法令牌但**没有**提供 TSA 信任输入：签名未验证，锚定未证明（绝不判锚定）。 */
  | 'ANCHOR_UNTRUSTED'
  /** 令牌声明的摘要/签名算法不受支持（只支持 SHA-256/384/512 + RSA-PKCS#1/ECDSA）——不猜。 */
  | 'ANCHOR_UNSUPPORTED_HASH'
  /** 调用方给了期望 nonce，但令牌 TSTInfo.nonce 缺失或不等（重放/错配）。 */
  | 'ANCHOR_NONCE_MISMATCH'
  /** genTime 不满足调用方的时间窗口（未来过远 / 超过最大年龄）。 */
  | 'ANCHOR_TIME_INVALID'
  /** 调用方提供的 CRL/OCSP 证据判定叶子证书已吊销。 */
  | 'ANCHOR_REVOKED'
  /** 正面的可机读记录：该锚的 imprint 匹配**且** CMS 签名已验证（不压 `ok`/`compliant`）。 */
  | 'ANCHOR_VERIFIED'
  /** 空包（receipts 为空数组）：空真值不得判 ok（vacuous every），机读为 EMPTY_PACK。 */
  | 'EMPTY_PACK'
  /** 包/回执形状非法（null、receipts 非数组、缺 payload/anchors 等）——fail-closed 拒绝，不抛裸异常。 */
  | 'MALFORMED_PACK'
  /** 与调用方提供的可信摘要（条数/尾哈希）不符——检出尾截断/尾篡改。 */
  | 'EXPECTED_MISMATCH'
  /**
   * 回执载荷的 issuerId 与包级/调用方期望的 issuerId 不一致——重贴标签检出
   * （2026-11-11 审计 P2：结构层此前不核对 issuer 身份标签，重贴标签的包可判
   * 「结构完好」误导展示/归责层）。
   */
  | 'ISSUER_MISMATCH'
  /** 回执保留期已过（retentionUntil < 复核时刻）——保留承诺未兑现。 */
  | 'RETENTION_EXPIRED'
  /** counterparty_binding.envelope_hash 与调用方期望不符。 */
  | 'COUNTERPARTY_MISMATCH'
  /** 见证人（distinct TSA 签名者）数量未达到 quorum。 */
  | 'WITNESS_QUORUM_NOT_MET'
  /** quorum 配置非法或 2k-n>f 不成立：见证阈值不能提供所需容错。 */
  | 'WITNESS_QUORUM_UNSAFE'
  /** 回执策略入口的 options/now 等配置非法：不得静默回落默认策略。 */
  | 'RECEIPT_POLICY_INVALID';
