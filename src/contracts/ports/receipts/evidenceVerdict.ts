/** 证据信封离线验证结论（fail-closed：任一不满足即 valid=false）。 */
export interface EvidenceVerdict {
  /** 是否全部通过。 */
  readonly valid: boolean;
  /** 问题短码（机读；为空表示无问题）。 */
  readonly reasons: readonly string[];
  /** 重算的 payload 哈希与信封声明是否一致。 */
  readonly hashMatches: boolean;
  /** Ed25519 验签是否通过。 */
  readonly signatureValid: boolean;
  /** 是否携带至少一个外部锚。 */
  readonly anchorPresent: boolean;
  /** 是否所有外部锚均经注入验证器验证通过。 */
  readonly anchorVerified: boolean;
}
