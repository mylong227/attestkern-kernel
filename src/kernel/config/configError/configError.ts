import { ErrorCode,OmniError } from "../../../contracts/errors/omniError.ts";

export class ConfigError extends OmniError {
  public constructor(message: string) {
    super(ErrorCode.CONFIG_ERROR, `配置错误: ${String(message)}`);
  }
}
