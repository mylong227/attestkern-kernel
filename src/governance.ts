/**
 * 出处出证子路径（`@omniharness/kernel/governance`，M6.1 通电——盘点 §7 表 1）。
 *
 * `ProvenanceIssuer` 是全仓最接近「可验证」立身之本的模块（覆盖锚点防删头、
 * 收证方独立重算、查无依据标 unproven、无信任根报 signatureChecked:false），
 * 此前零引用。M5 回执链落地后它有了同构的接线对象；本子路径使其可发现、
 * 可承诺、可测试。
 */
export { ProvenanceIssuer } from './kernel/governance/provenanceIssuer.ts';
export type {
  ProvenanceAsset,
  ProvenanceBuildRequest,
  ProvenanceCertificate,
  ProvenanceIssuerIdentity,
  ProvenanceVerification,
} from './kernel/governance/provenanceIssuer.ts';
