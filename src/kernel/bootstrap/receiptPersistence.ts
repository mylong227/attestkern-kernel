/**
 * 回执持久化（M11 闭环）：把「自动回执」从进程内内存升级为**可跨重启续写的审计链**。
 *
 * ## 文件布局
 *
 * - 回执存档：`<dir>/<issuerId>.jsonl`，一行一条 `ActionReceipt`（append-only）；
 * - 签名密钥：`<dir>/<issuerId>.jsonl.key.pem`（PKCS#8 PEM，0600；**私钥，勿提交仓库**）。
 *
 * ## 诚实边界
 *
 * - 续链的合法性由 `ReceiptChain.adopt` 逐条校验（同 issuer / seq 连续 / 前驱相接）；
 *   损坏的存档直接抛错，不跳过、不截断、不「尽力修复」。
 * - 有签名的历史回执但密钥文件丢失 ⇒ 抛错（不生成新钥覆盖旧身份，也不静默改 issuer）。
 * - 本模块只负责**写**；复核仍用 `AuditPacks.verify` / `scripts/verifyReceipts.mjs`。
 */
export { ReceiptAppender } from "./receiptPersistence/receiptAppender.ts";
export type { ReceiptPaths } from "./receiptPersistence/receiptPaths.ts";
export type { ReceiptPersistOptions } from "./receiptPersistence/receiptPersistOptions.ts";
export { ReceiptStore } from "./receiptPersistence/receiptStore.ts";
