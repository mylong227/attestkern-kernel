/** 文件审计链选项。 */
export interface AuditLogOptions {
  readonly dir?: string | undefined;
  readonly path?: string | undefined;
  readonly hmacKey?: string | undefined;
  readonly durable?: boolean | undefined;
  readonly maxReadBytes?: number | undefined;
  /** 开启后日志超过读取窗口时自动封存为分段，链跨段延续；默认关闭保持既有语义。 */
  readonly rotation?: boolean | undefined;
}
