import type { BuildPolicySnapshotInput } from './buildPolicySnapshotInput.ts';
import type { PolicySnapshot } from '../runtime/policySnapshot.ts';

/**
 * 策略快照构建端口（阶段4-d-7，ADR-007）。
 *
 * 构建器依赖 `node:crypto` 与 JCS 序列化，属组合根装配责任；core 只认本端口，
 * 不 import 具体实现。缺省注入即为构建能力（组合根装配）；缺注入按 `NOT_CONFIGURED`
 * fail-closed（策略快照是审计链的一部分，不得静默降级为无快照）。
 */
export interface PolicySnapshotBuilderPort {
  /**
   * 构建快照（同输入恒得同 snapshotHash）。
   * @param input 策略事实（全部可 JSON 序列化）。
   * @returns 不可变快照。
   */
  build(input: BuildPolicySnapshotInput): PolicySnapshot;
}
