import { z } from 'zod';
import { ENV } from '../../../contracts/ports/config/envName.ts';
import { REASONING_EFFORTS } from '../../../contracts/ports/model/reasoningEffort.ts';
import { modelRouterSchema, routePriceSchema } from '../configError/modelRouterValidation.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

// 厂商的档位子集仍在请求编码时处理。独立价目表仅允许宿主传入。
const schema = z.strictObject({
  reasoning: z.enum(REASONING_EFFORTS, { error: '取值非法' }).optional(),
  modelRouter: modelRouterSchema.optional(),
  routePricing: z.record(z.string().regex(/\S/u), routePriceSchema).readonly().optional(),
});

export const modelRoutingSlice = new ConfigSlice(
  'modelRouting', 'model-access', schema, [ENV.reasoning], ['reasoning', 'modelRouter'], 'config.',
);
