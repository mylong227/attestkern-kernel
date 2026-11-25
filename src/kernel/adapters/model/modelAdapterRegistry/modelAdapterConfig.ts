
/** 构造一个模型适配器所需的配置（三种 OpenAI 系适配器共用同一形状）。 */
export interface ModelAdapterConfig {
  /** 端点地址。 */
  readonly baseUrl: string;
  /** 模型名。 */
  readonly model: string;
  /** API Key；免 Key 适配器（本地 `llamacpp`）可缺省。 */
  readonly apiKey?: string | undefined;
}
