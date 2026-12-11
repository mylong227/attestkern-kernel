import { ErrorCode, AttestError } from "../../../contracts/errors/attestError.ts";

export class ConfigError extends AttestError {
  public constructor(message: string) {
    super(ErrorCode.CONFIG_ERROR, `配置错误: ${String(message)}`);
  }
}
