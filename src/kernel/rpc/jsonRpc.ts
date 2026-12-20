/**
 * 阶段3步骤3.4-a：JSON-RPC 编解码 实现归位 foundation（纯算法叶子），本文件保留薄 facade 维持公开 API，
 * 声明周期内逐步退役（阶段5），不新建别名。实现见 src/foundation/。
 */
export { JsonRpc, jsonRpc } from '../../foundation/jsonRpc.ts';
export type { RpcRequest, RpcResponse, RpcNotification, RpcError, RpcMessage } from '../../foundation/jsonRpc.ts';
