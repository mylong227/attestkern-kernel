/**
 * 官方 MCP conformance `checks.json` 中单个 check 的最小形状（实测 0.2.0-alpha.12）。
 *
 * 官方写出的 check 为 `{ id, name, description, status, timestamp, specReferences?, details? }`，
 * status ∈ SUCCESS / FAILURE / WARNING / INFO。投影只取判据相关字段，忽略人读展示字段。
 */
export interface ConformanceCheck {
  /** 稳定检查 id（基线按此引用）。 */
  readonly id: string;
  /** SUCCESS=通过；FAILURE/WARNING=失败；INFO=信息项（不参与 pass/fail）。 */
  readonly status: 'SUCCESS' | 'FAILURE' | 'WARNING' | 'INFO' | string;
}
