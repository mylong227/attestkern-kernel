import type { RpcMethodSchema } from './rpcMethodSchema.ts';

/** 一个可版本化、可生成客户端的 RPC 协议清单。 */
export interface RpcProtocol {
  readonly version: number;
  readonly methods: readonly RpcMethodSchema[];
}

export type { RpcProtocolSchemaOptions } from './rpcProtocol/rpcProtocolSchemaOptions.ts';
export type { RpcValidationLimits } from './rpcProtocol/rpcValidationLimits.ts';
