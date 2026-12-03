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

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
/** 随脚本发布的 provider 配置（端点/默认模型/凭据环境变量名，全部是数据）。 */
export const DEFAULT_MODEL_CONFIG = resolve(HERE, '..', 'eval', 'models.json');

/** 模型规格解析失败（问题码机读，CLI 据 code 决定退出码）。 */
export class ModelSpecError extends Error {
  /**
   * @param {string} code 机读问题码（MODEL_PROVIDER_UNKNOWN / MODEL_CONFIG_INVALID / MODEL_API_KEY_MISSING）。
   * @param {string} message 可行动说明。
   */
  /** 机器可读问题码（消费方据此分流）。 */
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ModelSpecError';
    this.code = code;
  }
}

/** 解析 `dist/<相对路径>` 的 file URL（与既有 eval 脚本同一口径）。 */
const distUrl = (relativePath) => {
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
   * @param {string} [configPath] 配置文件路径（缺省 `scripts/eval/models.json`）。
   * @returns {Promise<Record<string, {adapter: 'openai'|'anthropic'|'responses', baseUrl: string, model: string, apiKeyEnv: string, requiresApiKey?: boolean}>>} provider 表。
   * @throws {ModelSpecError} 文件不可读 / JSON 非法 / 形状不合法时抛 MODEL_CONFIG_INVALID。
   */
  static async loadProviders(configPath = DEFAULT_MODEL_CONFIG) {
    const { Shape } = await import(distUrl('kernel/util/shapeGuard.js'));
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
    let raw;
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
    return raw.providers;
  }

  /**
   * 解析一次真实模型规格（CLI 覆盖 > provider 配置）。
   * @param {object} options 解析选项。
   * @param {string} options.provider provider 标识（`mock` 表示确定性适配器）。
   * @param {string} [options.configPath] provider 配置路径。
   * @param {string} [options.model] 覆盖模型名。
   * @param {string} [options.baseUrl] 覆盖端点。
   * @param {string} [options.apiKeyEnv] 覆盖凭据环境变量名。
   * @param {NodeJS.ProcessEnv} [options.env] 凭据来源（缺省 `process.env`；测试可注入）。
   * @returns {Promise<object>} `{kind:'mock'}` 或 `{kind:'real', provider, adapter, baseUrl, model, apiKey, apiKeyEnv}`。
   * @throws {ModelSpecError} provider 未知 / 缺凭据时抛错（不静默回退 mock）。
   */
  static async resolve(options) {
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
   * 构造真实 ModelPort（动态 import dist 适配器；仅 `kind:'real'` 可调用）。
   * @param {object} spec {@link ModelPortFactory.resolve} 的返回值。
   * @returns {Promise<import('../../dist/contracts/ports/model/model.js').ModelPort>} 模型端口。
   * @throws {ModelSpecError} mock 规格或适配器不受支持时抛错。
   */
  static async createPort(spec) {
    if (spec.kind !== 'real') {
      throw new ModelSpecError('MODEL_SPEC_NOT_REAL', 'createPort 只接受真实模型规格');
    }
    if (spec.adapter === 'responses') {
      const { ResponsesModel } = await import(distUrl('kernel/adapters/model/responsesModel.js'));
      return new ResponsesModel({ baseUrl: spec.baseUrl, apiKey: spec.apiKey, model: spec.model });
    }
    if (spec.adapter === 'openai') {
      const { OpenAiCompatibleModel } = await import(
        distUrl('kernel/adapters/model/openAiCompatibleModel.js')
      );
      return new OpenAiCompatibleModel({
        baseUrl: spec.baseUrl,
        apiKey: spec.apiKey,
        model: spec.model,
      });
    }
    if (spec.adapter === 'anthropic') {
      const { AnthropicModel } = await import(distUrl('kernel/adapters/model/anthropicModel.js'));
      return new AnthropicModel({
        baseUrl: spec.baseUrl,
        apiKey: spec.apiKey,
        model: spec.model,
      });
    }
    throw new ModelSpecError(
      'MODEL_ADAPTER_UNSUPPORTED',
      `不支持的 adapter「${spec.adapter}」（允许 openai / anthropic / responses）`,
    );
  }

  /**
   * 可回显的规格描述（**永不包含 apiKey**）。
   * @param {object} spec 规格。
   * @returns {{provider: string, adapter: string, model: string, baseUrl: string}} 脱敏描述。
   */
  static describe(spec) {
    return {
      provider: spec.provider,
      adapter: spec.adapter ?? 'deterministic',
      model: spec.model,
      baseUrl: spec.baseUrl ?? '(in-process)',
    };
  }
}
