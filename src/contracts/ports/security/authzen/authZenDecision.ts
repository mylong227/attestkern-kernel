/** AuthZEN 裁决；`permit`/`deny` 对齐标准，`ask` 是内核扩展（强制进审批，绝不静默放行）。 */
export type AuthZenDecision = 'permit' | 'deny' | 'ask';
