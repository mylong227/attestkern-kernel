import type { ConformalSnapshotInput } from './conformalSnapshotInput.ts';

export type { ConformalSnapshotInput };

/**
 * 共形快照 id 端口（阶段4-d-6-b，ADR-007 第 3 类）：AAT 审计决策记录的快照 id 计算。
 *
 * id 口径必须与放行装饰器、离线复核器**逐位同一**（`SHA-256(JCS({...}))`）；
 * 依赖 `node:crypto` 的实现住 kernel/security，由组合根装配，core 只认本端口。
 */
export interface ConformalSnapshotIdPort {
  /**
   * 快照 id：`SHA-256(JCS({effectClass, alpha, minCalibration, units, globalDigest}))`。
   * @param input 快照输入。
   * @returns 小写十六进制摘要。
   */
  snapshotId(input: ConformalSnapshotInput): string;
}
