import type { RpcMessage } from '../../../contracts/server/jsonRpc.ts';

/** 已解析的 HTTP 请求体。 */
export interface ParsedHttpBody {
  /** 归一化后的 JSON-RPC 消息。 */
  readonly messages: readonly RpcMessage[];
  /** 是否为批量数组。 */
  readonly batch: boolean;
}
