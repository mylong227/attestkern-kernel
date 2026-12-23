export const CONTENT_TRUST_TIERS = ['external', 'file', 'local', 'memory', 'unknown'] as const;

/** 工具输出来源内容信任级（值表唯一，类型由值表推导）。 */
export type ContentTrustTier = (typeof CONTENT_TRUST_TIERS)[number];
