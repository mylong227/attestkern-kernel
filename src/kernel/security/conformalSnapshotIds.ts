import type { ConformalSnapshotIdPort } from '../../contracts/ports/security/conformalSnapshotIdPort.ts';
import type { ConformalSnapshotInput } from '../../contracts/ports/security/conformalSnapshotIdPort.ts';
import { ConformalEvidenceBuilder } from './conformalEvidenceBuilder.ts';

/**
 * 共形快照 id 端口实现（阶段4-d-6-b，ADR-007 第 3 类）：委托 `ConformalEvidenceBuilder.snapshotId`。
 *
 * id 口径与放行装饰器、AAT 离线复核器逐位同一（同一实现类的唯一静态方法）。
 */
export class ConformalSnapshotIds implements ConformalSnapshotIdPort {
  /** {@inheritdoc ConformalSnapshotIdPort.snapshotId} */
  public snapshotId(input: ConformalSnapshotInput): string {
    return ConformalEvidenceBuilder.snapshotId(input);
  }
}
