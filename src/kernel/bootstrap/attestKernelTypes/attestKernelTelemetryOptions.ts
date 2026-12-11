
/** 长期运行遥测选项（`true` = 缺省落 `<workspace>/.attestkern/telemetry`）。 */
export interface AttestKernelTelemetryOptions {
  /** 落盘目录（文件固定名 `runtime-telemetry.log`）。 */
  readonly dir?: string | undefined;
  /** 直接指定文件路径（优先于 `dir`）。 */
  readonly path?: string | undefined;
}
