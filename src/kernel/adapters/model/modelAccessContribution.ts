/**
 * model-access 模块的适配器贡献清单（阶段3步骤3.3-b）。
 *
 * 唯一表体来源：从 `modelAdapterRegistry.ts` 搬出，归模块自己的贡献面。
 * `Record<ModelAdapterId, …>` 与契约清单编译期锁死——清单加名字漏表项直接编译报错。
 * 新增 provider 只在本表加一行（+ 契约 id + 测试），core / ConfigFactory / ConfigBuilder 不改。
 */
import type { ModelAdapterId } from '../../../contracts/ports/model/modelAdapterId/modelAdapterId.ts';
import type { ModelAdapterSpec } from './modelAdapterRegistry/modelAdapterSpec.ts';
import { AnthropicModel } from './anthropicModel.ts';
import { GeminiModel } from './geminiModel.ts';
import { LlamaCppModel } from './llamaCppModel.ts';
import { MockModel } from './mockModel.ts';
import { OpenAiCompatibleModel } from './openAiCompatibleModel.ts';
import { ResponsesModel } from './responsesModel.ts';

/** 演示适配器标识：既不连端点也不需要凭据。 */
export const MOCK_ADAPTER_ID: ModelAdapterId = 'mock';

/** 适配器标识 → 规格（不含 `id`，由 `MODEL_ADAPTER_IDS` 注入）。 */
export const MODEL_ACCESS_ADAPTERS: Readonly<Record<ModelAdapterId, Omit<ModelAdapterSpec, 'id'>>> = {
  // mock 无 defaultsId：它不连任何端点，构造也不需要配置。
  [MOCK_ADAPTER_ID]: { create: () => new MockModel() },
  openai: {
    defaultsId: 'openai',
    create: (config) =>
      new OpenAiCompatibleModel({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey ?? '',
        model: config.model,
      }),
  },
  anthropic: {
    defaultsId: 'anthropic',
    create: (config) =>
      new AnthropicModel({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey ?? '',
        model: config.model,
      }),
  },
  responses: {
    defaultsId: 'responses',
    create: (config) =>
      new ResponsesModel({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey ?? '',
        model: config.model,
      }),
  },
  llamacpp: {
    defaultsId: 'llamacpp',
    create: (config) =>
      new LlamaCppModel({
        baseUrl: config.baseUrl,
        model: config.model,
        apiKey: config.apiKey,
      }),
  },
  gemini: {
    defaultsId: 'gemini',
    create: (config) =>
      new GeminiModel({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey ?? '',
        model: config.model,
      }),
  },
};
