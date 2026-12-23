import { ErrorCode, AttestError } from "./attestError.ts";

export class ConfigError extends AttestError {
  public constructor(message: string) {
    super(ErrorCode.CONFIG_ERROR, `配置错误: ${String(message)}`);
  }
}
