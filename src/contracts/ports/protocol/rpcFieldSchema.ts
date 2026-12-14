import type { RpcFieldFormat } from './rpcFieldFormat.ts';
import type { RpcFieldType } from './rpcFieldType.ts';

/** RPC 字段声明：结构、必填、枚举、格式与递归子结构。 */
export interface RpcFieldSchema {
  readonly type: RpcFieldType;
  readonly required?: boolean | undefined;
  readonly enum?: readonly (string | number | boolean)[] | undefined;
  readonly format?: RpcFieldFormat | undefined;
  readonly items?: RpcFieldSchema | undefined;
  readonly properties?: Readonly<Record<string, RpcFieldSchema>> | undefined;
  readonly additionalProperties?: boolean | undefined;
}
