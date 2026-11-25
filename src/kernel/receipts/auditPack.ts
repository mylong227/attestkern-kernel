/**
 * 审计包导出与**离线独立复核器**（M5 立信交付物 4）。
 *
 * 复核器纪律（全部来自本仓 provenanceIssuer 的诚实传统，AUDIT §4.6）：
 *  - **不访问签发方**：只看包内字节——重算 payloadHash、核对 seq 连续与前驱链接；
 *  - **不谎报签名**：调用方不给信任根 ⇒ `signatureChecked:false`（有签名也只是没查）；
 *  - **锚定是合规档必填**：`anchors` 空 ⇒ `anchored:false`，`compliant` 恒 false；
 *  - **不谎报锚定**（2026-11-08 审计 P2，随后由真实验签器收口）：`anchored` 只认
 *    `Rfc3161Verifier` 的 `verified` 结论（TSTInfo imprint 重算匹配 + CMS 签名在调用方
 *    TSA 信任输入下验证通过）；无信任输入 ⇒ `ANCHOR_UNTRUSTED`，畸形/不符 ⇒ 对应
 *    `ANCHOR_*` 问题码——「令牌字节包含载荷哈希」绝不再判锚定；
 *  - **空真值不是完好**（2026-11-08 审计 P1）：`receipts: []` ⇒ `ok:false` + `EMPTY_PACK`；
 *  - **查无依据如实申报**：`unproven[]` 带原因码，不静默跳过。
 *
 * 信任边界：`expected`（第三参）是**带外**承诺，必须来自复核方自己信任的通道
 * （发布公告 / 签名摘要 / 锚定令牌）。不提供时只能得到「结构与链自洽」的结论——
 * 线性链无法检出尾截断/尾改写（尾条没有下一条绑定它），签发方也可整体重写一份自洽的新历史。
 *
 * 零出网：本模块不 import 任何网络设施（`m5-no-network-in-verify`）。
 */
export type { AuditArchiveVerdict } from "./auditPack/auditArchiveVerdict.ts";
export { AuditPacks } from "./auditPack/auditPacks.ts";
export type { TrustStore } from "./auditPack/trustStore.ts";
