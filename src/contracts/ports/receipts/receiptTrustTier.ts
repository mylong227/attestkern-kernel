/** 回执可复核性的三档：仅内部一致 / 有外部时间锚 / 有多方独立见证。 */
export type ReceiptTrustTier = 'self-consistent' | 'anchored' | 'witnessed';
