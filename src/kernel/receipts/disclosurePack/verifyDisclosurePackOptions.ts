import type { TrustStore } from '../auditPack/trustStore.ts';

/** 复核选项。 */
export interface VerifyDisclosurePackOptions {
  readonly trustStore?: TrustStore | undefined;
}
