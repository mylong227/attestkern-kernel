/**
 * OmniKernel 公开入口（唯一稳定面）。
 *
 * 一句话：**可嵌入的 agent 内核：可审计、fail-closed、模型中立。**
 *
 * 纪律：
 * - 只导出 `contracts` / `kernel` 内的符号；任何应用层（CLI / Web / Desktop）再导出都不得出现；
 * - 公开面总数 ≤60（`npm run api:check` 机检）；新增导出必须写清「谁会用」；
 * - 内部路径不承诺兼容，应用只应从本入口依赖。
 */
export { API_VERSION } from './version.ts';
export type { ApiVersion } from './version.ts';

export * from './contracts/index.ts';
export * from './kernel/index.ts';

// M11 一次接入（2026-11-06）：宿主只 import 一个符号就能装配全部宿主侧能力。
// 类型与更细的句柄经 `@omniharness/kernel/embed` 导出（顶层为省出符号位只放函数）。
export { createOmniKernel } from './kernel/bootstrap/createOmniKernel.ts';

// M5 立信（回执链）：顶层只放最小运行时核心 + 核心类型（含 M11 `createOmniKernel` 共 60/60）；
// 完整面经 @omniharness/kernel/receipts。
export { ReceiptChain } from './kernel/receipts/receiptChain.ts';
export { verifyAuditPack } from './kernel/receipts/auditPack.ts';
export { JoseReceiptSigner } from './kernel/receipts/anchors/joseSigner.ts';
export type { ActionReceipt } from './contracts/ports/receipts/actionReceipt.ts';
export type { ReceiptPayload } from './contracts/ports/receipts/receiptPayload.ts';
export type { AuditPack, AuditPackVerdict } from './contracts/ports/receipts/auditPack.ts';
