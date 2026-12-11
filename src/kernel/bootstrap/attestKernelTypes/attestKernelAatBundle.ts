import type { AatRecord } from '../../../contracts/ports/receipts/aat/aatRecord.ts';
import type { AatVerdict } from '../../../contracts/ports/receipts/aat/aatVerdict.ts';

/** AAT 导出结果（单会话离线审计证据）。 */
export interface AttestKernelAatBundle {
  readonly directory: string;
  readonly aatPath: string;
  readonly digestPath: string;
  /** `JCS({schemaVersion,sessionId,records,sessionHash})` 的 SHA-256。 */
  readonly digest: string;
  readonly records: readonly AatRecord[];
  readonly sessionHash: string;
  readonly verdict: AatVerdict;
}
