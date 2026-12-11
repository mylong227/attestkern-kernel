/**
 * 评测/对照脚本的模型端口工厂（M73 抽取，M75 复用）。
 *
 * 为什么单独成类：`eval:inject`（检索质量回填）与 `route:compare`（多模型路由质量对照）
 * 都要「按 provider 名解析端点/模型/凭据环境变量，再构造真实 ModelPort」，这是同一份
 * 逻辑；第二份手写必然漂移（AGENTS.md §5）。本类只依赖仓内 dist 产物（`Shape` 与
 * 模型适配器），不新增内核导出面。
 *
 * 诚实边界：本文件**不内置任何密钥**，也不读取宿主凭据文件——`apiKeyEnv` 只按名字取
 * 环境变量；缺键即 fail-closed（问题码机读），绝不静默回退 mock。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelPort } from '../../src/contracts/ports/model/modelPort.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
/** 随脚本发布的 provider 配置（端点/默认模型/凭据环境变量名，全部是数据）。 */
export const DEFAULT_MODEL_CONFIG = resolve(HERE, '..', 'eval', 'models.json');

/** 适配器标识（与 `scripts/eval/models.json` 的 `adapter` 字段同域）。 */
export type ModelAdapterKind = 'openai' | 'anthropic' | 'responses';

/** 单个 provider 的配置项（`models.json` 的 `providers.<id>` 值形状）。 */
export interface ModelProviderPreset {
  /** 适配器类型。 */
  readonly adapter: ModelAdapterKind;
  /** 端点。 */
  readonly baseUrl: string;
  /** 默认模型名。 */
  readonly model: string;
  /** 凭据环境变量名。 */
  readonly apiKeyEnv: string;
  /** 是否必须提供凭据（缺省 true）。 */
  readonly requiresApiKey?: boolean;
}

/** provider 配置表（provider 名 → 配置项）。 */
export type ProviderTable = Record<string, ModelProviderPreset>;

/** mock 档规格：确定性适配器，无端点/凭据。 */
export interface MockModelSpec {
  /** 档位判别字段。 */
  readonly kind: 'mock';
  /** provider 标识。 */
  readonly provider: string;
  /** 模型名。 */
  readonly model: string;
}

/** 真实档规格（`createPort` 唯一可构造端口的入参）。 */
export interface RealModelSpec {
  /** 档位判别字段。 */
  readonly kind: 'real';
  /** provider 标识。 */
  readonly provider: string;
  /** 适配器类型。 */
  readonly adapter: ModelAdapterKind;
  /** 端点。 */
  readonly baseUrl: string;
  /** 模型名。 */
  readonly model: string;
  /** 凭据（只在内存里）。 */
  readonly apiKey: string;
  /** 凭据环境变量名。 */
  readonly apiKeyEnv: string;
}

/** 已解析的模型规格：mock 或 real。 */
export type ResolvedModelSpec = MockModelSpec | RealModelSpec;

/** `resolve` 的解析选项（CLI 覆盖 > provider 配置）。 */
export interface ResolveModelOptions {
  /** provider 标识（`mock` 表示确定性适配器）。 */
  readonly provider?: string;
  /** provider 配置路径。 */
  readonly configPath?: string;
  /** 覆盖模型名。 */
  readonly model?: string;
  /** 覆盖端点。 */
  readonly baseUrl?: string;
  /** 覆盖凭据环境变量名。 */
  readonly apiKeyEnv?: string;
  /** 凭据来源（缺省 `process.env`；测试可注入）。 */
  readonly env?: NodeJS.ProcessEnv;
}

/** 模型规格解析失败（问题码机读，CLI 据 code 决定退出码）。 */
export class ModelSpecError extends Error {
  /** 机器可读问题码（消费方据此分流）。 */
  public readonly code: string;

  /**
   * @param code 机读问题码（MODEL_PROVIDER_UNKNOWN / MODEL_CONFIG_INVALID / MODEL_API_KEY_MISSING）。
   * @param message 可行动说明。
   */
  public constructor(code: string, message: string) {
    super(message);
    this.name = 'ModelSpecError';
    this.code = code;
  }
}

/** 解析 `dist/<相对路径>` 的 file URL（与既有 eval 脚本同一口径）。 */
const distUrl = (relativePath: string): string => {
  const base = REPO_ROOT.replace(/\\/g, '/');
  return new URL(`file:///${base}/dist/${relativePath}`).href;
};

/** 已解析的模型规格（密钥只在内存里，`describe` 永不回显它）。 */
export class ModelPortFactory {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('ModelPortFactory 是纯静态类，禁止实例化');
  }

  /**
   * 读取并校验 provider 配置（声明式形状，fail-closed）。
   * @param configPath 配置文件路径（缺省 `scripts/eval/models.json`）。
   * @returns provider 表。
   * @throws {ModelSpecError} 文件不可读 / JSON 非法 / 形状不合法时抛 MODEL_CONFIG_INVALID。
   */
  public static async loadProviders(configPath: string = DEFAULT_MODEL_CONFIG): Promise<ProviderTable> {
    const { Shape } = await import(distUrl('kernel/util/shapeGuard/shape.js'));
    const providerShape = Shape.objectOf({
      adapter: Shape.literal('openai', 'anthropic', 'responses'),
      baseUrl: Shape.isString,
      model: Shape.isString,
      apiKeyEnv: Shape.isString,
      requiresApiKey: Shape.optional(Shape.isBoolean),
    });
    const configShape = Shape.objectOf({
      version: Shape.literal(1),
      providers: Shape.recordOf(providerShape),
    });
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (error) {
      throw new ModelSpecError(
        'MODEL_CONFIG_INVALID',
        `模型配置不可读或非法 JSON：${configPath}（${error instanceof Error ? error.message : String(error)}）`,
      );
    }
    if (!configShape(raw)) {
      throw new ModelSpecError(
        'MODEL_CONFIG_INVALID',
        `模型配置形状不合法：${configPath}（需要 {version:1, providers:{<id>:{adapter,baseUrl,model,apiKeyEnv,requiresApiKey?}}}）`,
      );
    }
    return ModelPortFactory.providerTableOf(raw);
  }

  /**
   * 从已通过形状校验的配置里取出 provider 表（形状守卫已挡住非法值，此处只做类型收录）。
   * @param config 已通过 `configShape` 校验的配置对象。
   * @returns provider 表。
   * @throws {ModelSpecError} 形状意外缺失时抛 MODEL_CONFIG_INVALID（fail-closed）。
   */
  private static providerTableOf(config: unknown): ProviderTable {
    if (typeof config !== 'object' || config === null || !('providers' in config)) {
      throw new ModelSpecError('MODEL_CONFIG_INVALID', '模型配置缺少 providers 表');
    }
    const providers = config.providers;
    if (typeof providers !== 'object' || providers === null) {
      throw new ModelSpecError('MODEL_CONFIG_INVALID', '模型配置缺少 providers 表');
    }
    return providers as ProviderTable;
  }

  /**
   * 解析一次真实模型规格（CLI 覆盖 > provider 配置）。
   * @param options 解析选项。
   * @returns `{kind:'mock'}` 或 `{kind:'real', provider, adapter, baseUrl, model, apiKey, apiKeyEnv}`。
   * @throws {ModelSpecError} provider 未知 / 缺凭据时抛错（不静默回退 mock）。
   */
  public static async resolve(options: ResolveModelOptions): Promise<ResolvedModelSpec> {
    const provider = options.provider ?? 'mock';
    if (provider === 'mock') {
      return { kind: 'mock', provider: 'mock', model: 'deterministic-eval-model' };
    }
    const providers = await ModelPortFactory.loadProviders(options.configPath);
    const preset = providers[provider];
    if (preset === undefined) {
      throw new ModelSpecError(
        'MODEL_PROVIDER_UNKNOWN',
        `未知 provider「${provider}」；可用：mock / ${Object.keys(providers).join(' / ')}`,
      );
    }
    const env = options.env ?? process.env;
    const apiKeyEnv = options.apiKeyEnv ?? preset.apiKeyEnv;
    const apiKey = env[apiKeyEnv] ?? '';
    const requiresApiKey = preset.requiresApiKey !== false;
    if (requiresApiKey && apiKey.trim() === '') {
      throw new ModelSpecError(
        'MODEL_API_KEY_MISSING',
        `provider「${provider}」需要凭据环境变量 ${apiKeyEnv}（当前未设置）；` +
          '真实回填必须显式提供凭据，脚本不会回退 mock 冒充真实数字',
      );
    }
    return Object.freeze({
      kind: 'real',
      provider,
      adapter: preset.adapter,
      baseUrl: options.baseUrl ?? preset.baseUrl,
      model: options.model ?? preset.model,
      apiKey,
      apiKeyEnv,
    });
  }

  /**
   * 断言规格是真实档（fail-closed：mock 规格不可构造真实端口）。
   * @param spec 已解析规格。
   * @returns 真实档规格（收窄后可直接读端点/适配器字段）。
   * @throws {ModelSpecError} mock 规格时抛 MODEL_SPEC_NOT_REAL。
   */
  public static requireReal(spec: ResolvedModelSpec): RealModelSpec {
    if (spec.kind !== 'real') {
      throw new ModelSpecError('MODEL_SPEC_NOT_REAL', 'createPort 只接受真实模型规格');
    }
    return spec;
  }

  /**
   * 构造真实 ModelPort（动态 import dist 适配器；仅 `kind:'real'` 可调用）。
   * @param spec {@link ModelPortFactory.resolve} 的返回值。
   * @returns 模型端口。
   * @throws {ModelSpecError} mock 规格或适配器不受支持时抛错。
   */
  public static async createPort(spec: ResolvedModelSpec): Promise<ModelPort> {
    const real = ModelPortFactory.requireReal(spec);
    if (real.adapter === 'responses') {
      const { ResponsesModel } = await import(distUrl('kernel/adapters/model/responsesModel.js'));
      return new ResponsesModel({ baseUrl: real.baseUrl, apiKey: real.apiKey, model: real.model });
    }
    if (real.adapter === 'openai') {
      const { OpenAiCompatibleModel } = await import(
        distUrl('kernel/adapters/model/openAiCompatibleModel.js')
      );
      return new OpenAiCompatibleModel({
        baseUrl: real.baseUrl,
        apiKey: real.apiKey,
        model: real.model,
      });
    }
    if (real.adapter === 'anthropic') {
      const { AnthropicModel } = await import(distUrl('kernel/adapters/model/anthropicModel.js'));
      return new AnthropicModel({
        baseUrl: real.baseUrl,
        apiKey: real.apiKey,
        model: real.model,
      });
    }
    throw new ModelSpecError(
      'MODEL_ADAPTER_UNSUPPORTED',
      `不支持的 adapter「${String(real.adapter)}」（允许 openai / anthropic / responses）`,
    );
  }

  /**
   * 可回显的规格描述（**永不包含 apiKey**）。
   * @param spec 规格。
   * @returns 脱敏描述。
   */
  public static describe(spec: ResolvedModelSpec): {
    readonly provider: string;
    readonly adapter: string;
    readonly model: string;
    readonly baseUrl: string;
  } {
    return {
      provider: spec.provider,
      adapter: spec.kind === 'real' ? spec.adapter : 'deterministic',
      model: spec.model,
      baseUrl: spec.kind === 'real' ? spec.baseUrl : '(in-process)',
    };
  }
}

