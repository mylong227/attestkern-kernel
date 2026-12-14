import type { RpcFieldSchema } from './rpcFieldSchema.ts';

/** 单个 RPC 方法的参数、结果、错误与流式声明。 */
export interface RpcMethodSchema {
  readonly name: string;
  readonly owner: string;
  readonly params: Readonly<Record<string, RpcFieldSchema>>;
  readonly result: Readonly<Record<string, RpcFieldSchema>>;
  readonly errors?: readonly number[] | undefined;
  readonly stream?: { readonly event: string } | undefined;
  readonly deprecated?: string | undefined;
}
