import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';

export class NativeKernelUnavailableError extends AttestError {
  public constructor(message: string) {
    super(ErrorCode.NATIVE_KERNEL_UNAVAILABLE, message);
  }
}
