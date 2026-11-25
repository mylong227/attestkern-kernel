/**
 * 审计包（M16）：离线复核的**单文件交付物**。
 *
 * 构造：逐会话生成（或复用）执行证书，回执链存在时把链尾绑进证书；可选把执行图一起打包；
 * 可选给整包签名。复核：`AuditBundles.verify` 一次跑完事件证书/回执链/执行图/整包签名。
 *
 * @maturity L1 — 逐层复核与篡改检出由契约判据钉死；未实现压缩/加密/分片传输
 * @maturityEvidence tests/contract/auditBundle.test.ts
 */
export type { AuditBundleExpectation } from "./auditBundle/auditBundleExpectation.ts";
export type { AuditBundleRun } from "./auditBundle/auditBundleRun.ts";
export { AuditBundles } from "./auditBundle/auditBundles.ts";
export type { BuildAuditBundleOptions } from "./auditBundle/buildAuditBundleOptions.ts";
export type { VerifyAuditBundleOptions } from "./auditBundle/verifyAuditBundleOptions.ts";

/** 已签名审计包（契约类型再导出，保持既有引入路径）。 */
export type { SignedAuditBundle } from '../../contracts/ports/receipts/auditBundle.ts';
