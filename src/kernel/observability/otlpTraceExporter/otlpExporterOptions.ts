
/** OTLP/JSON 导出器选项。 */
export interface OtlpExporterOptions {
  /** Collector 端点（OTLP/HTTP traces 路径）。 */
  readonly endpoint: string;
  /** 服务名（写入 resource.attributes）。 */
  readonly serviceName?: string;
  /** 注入 fetch（测试用）。 */
  readonly fetchImpl?: typeof fetch;
  /** 最大缓冲 span 数，超出即触发 flush。 */
  readonly maxBatch?: number;
}
