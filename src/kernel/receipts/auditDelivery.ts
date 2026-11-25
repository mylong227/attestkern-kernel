/**
 * 审计交付编码（M20）：把审计包/披露包变成**可运输的字节**——gzip 压缩、口令加密
 * （scrypt + AES-256-GCM）、分片（manifest + 独立摘要分片）。
 *
 * ## 分层口径
 *
 * - **编码不复核**：`decode` 只还原字节并校验传输完整性（分片摘要 / 内容摘要 / GCM 认证），
 *   语义复核仍交给 `AuditBundles.verify` / `DisclosurePacks.verify`——与「签名不验语义」同一条线。
 * - **摘要口径不变**：对外锚定继续用 `AuditBundles.digest(bundle)`（包体 JCS 摘要）；
 *   manifest 的 `contentDigest` 是「交付对象本身的 JCS 摘要」（对已签名信封即含签名的整体），
 *   用于传输级完整性——两个口径各自成立，文档分开写。
 * - **诚实边界**：加密保护的是**机密性**（交付物经不可信信道/落盘场景）；完整性与来源
 *   仍由包签名 + 信任根承担；口令强度是宿主责任。scrypt 参数（N/r/p）随 manifest 如实
 *   记录，复核方零出网可解。
 *
 * @maturity L1 — roundtrip / 分片篡改 / 口令错误 / 压缩收益 / CLI 由契约判据钉死
 * @maturityEvidence tests/contract/auditDelivery.test.ts
 */

export { AuditDeliveries } from "./auditDelivery/auditDeliveries.ts";
export type { AuditDeliveryArtifact } from "./auditDelivery/auditDeliveryArtifact.ts";
export type { AuditDeliveryDecodeOptions } from "./auditDelivery/auditDeliveryDecodeOptions.ts";
export type { AuditDeliveryManifest } from "./auditDelivery/auditDeliveryManifest.ts";
export type { AuditDeliveryOptions } from "./auditDelivery/auditDeliveryOptions.ts";
export type { AuditDeliveryPart } from "./auditDelivery/auditDeliveryPart.ts";
export type { AuditDeliveryPayload } from "./auditDelivery/auditDeliveryPayload.ts";
