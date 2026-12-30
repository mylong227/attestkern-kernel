import { z } from 'zod';
import type { FileConfig } from '../../../contracts/ports/config/fileConfig.ts';
import { ConfigError } from '../../../contracts/errors/configError.ts';
import { MODEL_ADAPTER_IDS } from '../../../contracts/ports/model/modelAdapterId/modelAdapterIds.ts';
import { ROUTER_STRATEGIES } from '../../../contracts/ports/model/routerStrategy.ts';
import { ROUTE_CAPABILITIES } from '../../../contracts/ports/model/routerEntry.ts';
import { RouterEntryPricing } from '../../adapters/model/install/pricing.ts';
import { ConfigSectionGuard } from '../configSectionGuard.ts';

const nonBlank = z.string({ error: '必须是非空字符串' }).regex(/\S/u, '必须是非空字符串');
const price = z.number().nonnegative();
export const routePriceSchema = z.strictObject({
  inputPer1M: price,
  outputPer1M: price,
  cachedInputPer1M: price.optional(),
  cacheWriteInputPer1M: price.optional(),
}).readonly();

// 旧单位只允许出现在路由条目里。拒绝换算后溢出的值，实际换算仍由 RouterEntryPricing 负责。
const perThousand = price.max(Number.MAX_VALUE / 1_000);
const legacyPrice = z.strictObject({ inputPer1k: perThousand, outputPer1k: perThousand }).readonly();
const urlError = '必须是 http(s) 地址';
const contextError = '必须是正整数';
export const modelRouterEntrySchema = z.strictObject({
  model: nonBlank,
  capabilities: z.array(z.enum(ROUTE_CAPABILITIES))
    .refine(items => new Set(items).size === items.length, '能力不能重复').readonly().exactOptional(),
  adapter: nonBlank.pipe(z.enum(MODEL_ADAPTER_IDS, { error: '适配器非法' })).exactOptional(),
  provider: nonBlank.exactOptional(),
  apiKey: nonBlank.exactOptional(),
  apiKeyEnv: nonBlank.exactOptional(),
  baseUrl: z.string({ error: urlError }).regex(/^https?:\/\/\S+$/u, urlError).exactOptional(),
  maxContextTokens: z.int({ error: contextError }).positive(contextError).exactOptional(),
  pricing: z.union([routePriceSchema, legacyPrice], { error: '必须是对象，且定价须为同一单位的有限非负数' }).exactOptional(),
}, { error: '必须是对象' }).readonly();

const shapeError = '需含字符串 strategy 与数组 entries';
const routerShape = z.strictObject({
  strategy: z.string({ error: shapeError }),
  entries: z.array(modelRouterEntrySchema, { error: shapeError }),
  taskField: nonBlank.exactOptional(),
  roles: z.record(nonBlank, nonBlank, { error: '必须是「角色 → 模型名」对象' }).readonly().exactOptional(),
}, { error: shapeError });

// 独立段检查保留结构校验语义。完整文件和启动快照还要求支持的策略及至少一个候选模型。
export const modelRouterSchema = routerShape.extend({
  strategy: z.enum(ROUTER_STRATEGIES, { error: '策略非法' }),
  entries: routerShape.shape.entries.min(1, '不能为空').readonly(),
}).superRefine(({ entries, roles }, ctx) => {
  if (ctx.issues.length > 0) return;
  // 路由可按提供方区分，预算按模型名计费。同名候选必须共享完整单价。
  const prices = new Map<string, z.output<typeof routePriceSchema> | undefined>();
  for (const [index, { model, pricing }] of entries.entries()) {
    const current = pricing === undefined ? undefined : RouterEntryPricing.normalize(pricing);
    const previous = prices.get(model);
    if (prices.has(model) && (
      previous?.inputPer1M !== current?.inputPer1M || previous?.outputPer1M !== current?.outputPer1M ||
      previous?.cachedInputPer1M !== current?.cachedInputPer1M ||
      previous?.cacheWriteInputPer1M !== current?.cacheWriteInputPer1M
    )) {
      ctx.addIssue({ code: 'custom', path: ['entries', index, 'pricing'], message: '同名模型的定价必须一致' });
    }
    prices.set(model, current);
  }
  for (const [role, target] of Object.entries(roles ?? {})) {
    if (!prices.has(target)) {
      ctx.addIssue({ code: 'custom', path: ['roles', role], message: '角色指向的模型不在候选列表中' });
    }
  }
}).readonly();

export class ModelRouterValidation {
  private readonly schema: z.ZodType;

  public constructor(schema: z.ZodType) {
    this.schema = schema;
  }

  public validate(cfg: FileConfig): void {
    const issue = ConfigSectionGuard.validateSchema('modelRouter', this.schema, cfg.modelRouter);
    if (issue !== undefined) throw new ConfigError(issue);
  }
}

export const routerShapeValidation = new ModelRouterValidation(routerShape);
export const modelRouterValidation = new ModelRouterValidation(modelRouterSchema);
