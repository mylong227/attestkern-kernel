import type { ModelAdapterId } from '../modelAdapterId/modelAdapterId.ts';

/**
 * 内置适配器的端点类型。OpenAI 协议有两个端点（chat/completions、responses），
 * 在本仓分别由 `openai` 与 `responses` 适配器承载，所以矩阵标识把适配器与端点类型分列。
 */
export const MODEL_ENDPOINTS = {
  mock: 'mock',
  openai: 'chat/completions',
  anthropic: 'messages',
  responses: 'responses',
  gemini: 'generateContent',
  llamacpp: 'api/chat',
} as const satisfies Record<ModelAdapterId, string>;

/** 端点类型。 */
export type ModelEndpoint = (typeof MODEL_ENDPOINTS)[keyof typeof MODEL_ENDPOINTS];
