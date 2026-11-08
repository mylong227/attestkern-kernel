/**
 * @beta
 * 工具输出来源**内容信任级**（越不可信越敏感）。
 *
 * 2026-10-11 从 `src/kernel/security/toolOutputTrust.ts` 外迁至端口层：`ports/config/omniHarnessConfig.ts`
 * 需要这个类型来表达"外部内容信任档"的配置面，而原先它从**实现文件**导入 ⇒ 触发
 * `architectureGate` 的 `ports→实现层` 禁边。类型本身不含任何实现，属端口层该有的东西。
 *
 * 2026-11-07 审计 P2：改名 `ContentTrustTier`——此前与资产域的 `TrustTier`
 *（`core`/`signed`/`evolved`/`external`，回答「谁签的字」）同名却语义不同，
 * 同名双义是配置/治理面最容易看错的坑。
 */
export const CONTENT_TRUST_TIERS = ['external', 'file', 'local', 'memory', 'unknown'] as const;

/** 工具输出来源内容信任级（值表唯一，类型由值表推导）。 */
export type ContentTrustTier = (typeof CONTENT_TRUST_TIERS)[number];
