import type { AnchorVerificationStatus } from "../../../../contracts/ports/receipts/auditPack.ts";

/** 验证结论状态（`none` 由审计包层表示「没有锚」，验证器本身不返回）。 */
export type Rfc3161VerdictStatus = Exclude<AnchorVerificationStatus, 'none'>;
