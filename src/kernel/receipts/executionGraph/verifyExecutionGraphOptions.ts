import type { TrustStore } from '../auditPack/trustStore.ts';

/** 复核选项。 */
export interface VerifyExecutionGraphOptions {
  readonly trustStore?: TrustStore | undefined;
}
