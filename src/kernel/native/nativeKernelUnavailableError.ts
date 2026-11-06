import { OmniError, ErrorCode } from '../../contracts/errors/omniError.ts';

export class NativeKernelUnavailableError extends OmniError {
  public constructor(message: string) {
    super(ErrorCode.NATIVE_KERNEL_UNAVAILABLE, message);
  }
}
