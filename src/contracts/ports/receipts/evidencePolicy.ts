/** 证据信封离线验证策略。 */
export interface EvidencePolicy {
  /** 是否要求至少一个外部锚（缺省 true：缺锚即拒绝）。 */
  readonly requireAnchor: boolean;
  /** 信任的签名主体集合（空集表示不限制 signerId）。 */
  readonly trustedSigners: readonly string[];
}
