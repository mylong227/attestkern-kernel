/**
 * 选择性披露包（M18）：构建与离线复核「最小披露仍可验」的交付物。
 *
 * 与审计包（M16）的分工：审计包交付**全量**事件流（归档取证）；披露包只交付
 * 选中的子集事件，每条附 M14 的包含证明锚回证书 Merkle 根——收证方不拿全量流
 * 也能逐条复核「这条事件属于这次运行、在这个位置」。回执链按证书绑定裁剪到
 * **必需前缀**（第 1 条到最大绑定条数），是包级全局链的自然最小化。
 *
 * 复核层序：形状 → 证书自洽 → 逐条包含证明 → 回执链前缀 → 绑定比对 → 整包签名。
 * 未实现：子集之外的存在性证明（不证明未披露事件存在/不存在）、跨包披露引用。
 *
 * @maturity L1 — roundtrip / 最小化 / 篡改矩阵 / 前缀绑定 / 签名语义由契约判据钉死
 * @maturityEvidence tests/contract/disclosurePack.test.ts
 */
export type { BuildDisclosurePackOptions } from "./disclosurePack/buildDisclosurePackOptions.ts";
export type { DisclosurePackRun } from "./disclosurePack/disclosurePackRun.ts";
export { DisclosurePacks } from "./disclosurePack/disclosurePacks.ts";
export type { VerifyDisclosurePackOptions } from "./disclosurePack/verifyDisclosurePackOptions.ts";
