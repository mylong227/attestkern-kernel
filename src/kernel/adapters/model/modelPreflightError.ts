import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';

/** 仅请求构造边界能证明未进入传输。保持原领域错误码，不能按错误码猜测是否已计费。 */
export class ModelPreflightError extends AttestError {
  public readonly attempts = 0;
  public readonly retryable = false;

  public constructor(cause: unknown) {
    super(cause instanceof AttestError ? cause.code : ErrorCode.INVALID_ARGUMENT, ErrorMessage.of(cause), { cause });
  }
}
