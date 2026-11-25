import type { TrustStore } from "../auditPack.ts";

/** 复核选项。 */
export interface VerifyExecutionGraphOptions {
  readonly trustStore?: TrustStore | undefined;
}
