/**
 * 能力格的状态（EX-01）：五态互斥。
 *
 * - `declared`：部署方或厂商声明，未经本仓验证；
 * - `controlled-pass`：本仓受控测试通过（模拟传输 + 各协议合法响应片段），带用例标识与日期；
 * - `real-verified`：真实端点验证通过，带验证标识与日期；
 * - `unsupported`：已知不支持（编解码器无法承载，或该版本已证实不支持）；
 * - `unknown`：没有任何证据。这是缺省值，不得被同协议其它模型的证据填补。
 */
export const MODEL_CAPABILITY_STATUSES = [
  'declared',
  'controlled-pass',
  'real-verified',
  'unsupported',
  'unknown',
] as const;

/** 能力格状态。 */
export type ModelCapabilityStatus = (typeof MODEL_CAPABILITY_STATUSES)[number];
