/** 文件审计链选项。 */
export interface AuditLogOptions {
  readonly dir?: string | undefined;
  readonly path?: string | undefined;
  readonly hmacKey?: string | undefined;
  readonly durable?: boolean | undefined;
  readonly maxReadBytes?: number | undefined;
}
