import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';

export class EgressBlockedError extends AttestError {
  /** 被拒绝的 URL。 */
  public readonly url: string;

  public constructor(message: string, url: string) {
    super(ErrorCode.EGRESS_BLOCKED, message);
    this.url = url;
  }
}
