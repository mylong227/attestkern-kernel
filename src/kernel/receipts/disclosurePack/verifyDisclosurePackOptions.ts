import type { TrustStore } from "../auditPack.ts";

/** 复核选项。 */
export interface VerifyDisclosurePackOptions {
  readonly trustStore?: TrustStore | undefined;
}
