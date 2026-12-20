/** foundation 归属（阶段3步骤3.4-a）：JSON-RPC 编解码（JsonRpc），零依赖纯算法叶子，不碰 I/O/env/时钟/业务实现。 */
import type { RpcRequest } from '../contracts/ports/server/rpcRequest.ts';
import type { RpcResponse } from '../contracts/ports/server/rpcResponse.ts';
import type { RpcNotification } from '../contracts/ports/server/rpcNotification.ts';
import type { RpcMessage } from '../contracts/ports/server/rpcMessage.ts';

export type { RpcRequest } from '../contracts/ports/server/rpcRequest.ts';
export type { RpcResponse } from '../contracts/ports/server/rpcResponse.ts';
export type { RpcNotification } from '../contracts/ports/server/rpcNotification.ts';
export type { RpcError } from '../contracts/ports/server/rpcError.ts';
export type { RpcMessage } from '../contracts/ports/server/rpcMessage.ts';

/**
 * JSON-RPC 协议工具。
 *
 * 无隐式状态，同一实例可并发复用（默认实例见文件末尾组合根门面）。
 * `OOP 收口`（2026-09-11）：原静态方法族改为实例方法，消除 `static`。
 */
export class JsonRpc {
  /**
   * 是否为请求或通知（含 method）。
   * @param message 已解析的 RPC 消息。
   * @returns 含 method 返回 true（类型收窄为请求或通知）。
   */
  public isCall(message: RpcMessage): message is RpcRequest | RpcNotification {
    return 'method' in message;
  }

  /**
   * 是否为带 id 的请求。
   * @param message 已解析的 RPC 消息。
   * @returns 同时含 method 与 id 返回 true（类型收窄为 RpcRequest）。
   */
  public isRequest(message: RpcMessage): message is RpcRequest {
    return 'method' in message && 'id' in message;
  }

  /**
   * 构造响应。
   * @param id 对应请求的 id。
   * @param result 成功结果载荷。
   * @returns JSON-RPC 2.0 响应对象。
   */
  public response(id: number | string, result: unknown): RpcResponse {
    return { jsonrpc: '2.0', id, result };
  }

  /**
   * 构造请求（带 id 的调用）。
   * @param id 请求 id（响应按此关联）。
   * @param method 方法名。
   * @param params 方法参数（可选）。
   * @returns JSON-RPC 2.0 请求对象。
   */
  public request(
    id: number | string,
    method: string,
    params?: Record<string, unknown>,
  ): RpcRequest {
    return { jsonrpc: '2.0', id, method, params };
  }

  /**
   * 构造错误响应。
   * @param id 对应请求的 id。
   * @param code JSON-RPC 错误码（如 -32700、-32001）。
   * @param message 错误描述。
   * @returns 带 error 字段的响应对象。
   */
  public errorResponse(id: number | string, code: number, message: string, data?: unknown): RpcResponse {
    return { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } };
  }

  /**
   * 构造通知。
   * @param method 通知方法名。
   * @param params 通知参数。
   * @returns 无 id 的 JSON-RPC 2.0 通知对象。
   */
  public notify(method: string, params: Record<string, unknown>): RpcNotification {
    return { jsonrpc: '2.0', method, params };
  }

  /**
   * 解析消息（无效 JSON 或非 RPC 结构返回 undefined）。
   *
   * 2026-11-12 审计 P1（M50 形状守卫前置）：协议边界最外层此前只查「有 jsonrpc 键」，
   * 版本降级帧（`"1.0"`）、缺 method 的调用帧、id 为对象/数组的帧全部放行到下游分发。
   * 现按 JSON-RPC 2.0 严格形状守卫：`jsonrpc === '2.0'`、调用帧 `method: string`、
   * `id: number|string|null`（通知无 id）。
   * @param raw 原始文本帧。
   * @returns 解析出的 RPC 消息；非法输入返回 undefined。
   */
  public parse(raw: string): RpcMessage | undefined {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    const frame = parsed as { readonly jsonrpc?: unknown; readonly method?: unknown; readonly id?: unknown };
    if (frame.jsonrpc !== '2.0') {
      return undefined;
    }
    const validId =
      typeof frame.id === 'number' || typeof frame.id === 'string' || frame.id === null;
    // 有 method ⇒ 调用（请求须有合法 id；通知无 id）。
    // 无 method ⇒ 只可能是响应：JSON-RPC 2.0 规范要求 result 或 error 至少一个。
    if ('method' in frame) {
      if (typeof frame.method !== 'string' || frame.method === '') return undefined;
      if ('id' in frame && !validId) return undefined;
    } else if (!validId || !('result' in frame || 'error' in frame)) {
      return undefined;
    }
    return parsed as RpcMessage;
  }
}

// ---- 组合根门面：默认协议工具实例（调用点以 `jsonRpc.xxx` 零构造复用） ----
/** 默认 JSON-RPC 协议工具实例（无状态）。 */
export const jsonRpc = new JsonRpc();
