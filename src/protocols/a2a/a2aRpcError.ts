import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 保留 A2A/JSON-RPC 标准错误码，HTTP 层无需解析错误文案。 */
export class A2aRpcError extends AttestError {
  /** @param rpcCode 标准协议错误码。@param message 可读错误。 */
  public constructor(public readonly rpcCode: number, message: string) {
    super(ErrorCode.INVALID_ARGUMENT, message);
  }
}
