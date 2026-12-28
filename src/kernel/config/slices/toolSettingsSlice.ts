import { z } from 'zod';
import { decisionEngineSchema } from '../decisionEngineConfigValidator.ts';
import { MEDIA_ENV_KEYS } from '../mediaConfigResolver.ts';
import { mediaSchema } from '../mediaConfigValidator.ts';
import { ConfigSlice } from '../schema/configSlice.ts';
import { toolCacheSchema } from '../toolCacheConfigValidator.ts';

// 延迟工具清单仅由宿主传入。未提供配置时不改变工具注册、缓存或决策行为。
const schema = z.strictObject({
  deferredTools: z.array(z.string()).readonly().optional(),
  toolCache: toolCacheSchema.optional(),
  decisionEngine: decisionEngineSchema.optional(),
  media: mediaSchema.optional(),
});

export const toolSettingsSlice = new ConfigSlice(
  'toolSettings', 'tools', schema, MEDIA_ENV_KEYS, ['toolCache', 'decisionEngine', 'media'], 'config.',
);
