
/** 导出器选项。 */
export interface OtlpMetricsExporterOptions {
  readonly endpoint: string;
  readonly serviceName?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}
