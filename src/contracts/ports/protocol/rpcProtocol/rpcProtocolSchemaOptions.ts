import type { RpcValidationLimits } from './rpcValidationLimits.ts';

/** RPC schema 构造选项。 */
export interface RpcProtocolSchemaOptions {
  readonly limits?: RpcValidationLimits | undefined;
}
