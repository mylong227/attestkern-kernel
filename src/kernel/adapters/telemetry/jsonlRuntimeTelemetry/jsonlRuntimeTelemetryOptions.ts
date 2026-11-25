
/** JSONL 长期运行遥测存储选项。 */
export interface JsonlRuntimeTelemetryOptions {
  /** 直接指定落盘文件路径。 */
  readonly path?: string;
  /** 指定目录（落盘为 `<dir>/runtime-telemetry.log`）。 */
  readonly dir?: string;
}
