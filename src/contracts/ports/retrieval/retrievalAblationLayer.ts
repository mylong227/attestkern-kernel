/** 逐层消融的阶段（依次叠加：原文 → 情境前缀 → RRF 融合 → 投毒闸门）。 */
export type RetrievalAblationLayer = 'raw' | 'contextual' | 'fused' | 'gated';
