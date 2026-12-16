/**
 * 真实 Rekor 只读条目离线复核的问题码（机读，fail-closed）。
 *
 * 顺序即验证顺序：形状 → 叶哈希 → 包含证明 → 校验点 → SET → 身份绑定。
 * 任一环节不满足即返回对应码，不抛裸异常。
 */
export const REKOR_PROBLEM_CODES = [
  'shape-invalid',
  'leaf-mismatch',
  'proof-root-mismatch',
  'checkpoint-mismatch',
  'checkpoint-signature-invalid',
  'set-signature-invalid',
  'key-invalid',
] as const;

export type RekorProblemCode = (typeof REKOR_PROBLEM_CODES)[number];
