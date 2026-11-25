
/** 单个模型适配器的兜底端点与凭据来源（`defaults/endpoints.json` 的记录形状）。 */
export interface ModelAdapterDefaults {
  /** 适配器标识（`--model-adapter` 取值）。 */
  readonly id: string;
  /** 兜底端点（未显式配置 baseUrl 时使用）。 */
  readonly baseUrl: string;
  /** 兜底模型名（未显式配置 model 时使用）。 */
  readonly model: string;
  /** 是否必须提供 API Key（本地 Ollama 等免 Key）。 */
  readonly requiresApiKey: boolean;
  /** API Key 的环境变量名（同时用于拼错误提示，改名后提示自动跟随）。 */
  readonly apiKeyEnv?: string;
  /** 端点环境变量名。 */
  readonly baseUrlEnv?: string;
  /** 模型名环境变量名。 */
  readonly modelEnv?: string;
  /** 维护说明（来源、为何这么配、与哪个预设不可合并）。 */
  readonly notes?: string;
}
