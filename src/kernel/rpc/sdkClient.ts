/**
 * SDK 客户端：socket 上的 JSON-RPC 客户端（请求-响应 + 服务端通知订阅）。
 *
 * 2026-11-03 曾以「外部 SDK 客户端不是内核能力，且零引用」删出内核；该理由已失效
 * （真实消费者在案），且内核 rpc 域此前只有**服务端半边**（`jsonRpc.ts` + transport 族）
 * ——客户端半边是它的天然配对。按「中枢 = 完整能力集」（ARCHITECTURE §7.1）重审迁入。
 *
 * 生成的 SDK 直接接两个能力：`call`（请求-响应）与 `on`（通知订阅）；
 * 传输经 `SdkSocket` 端口注入（WebSocket / 内存管道 / 测试假 socket 同权）。
 */
import type { SdkSocket } from '../../contracts/ports/server/sdkSocket.ts';
import { PendingRequests } from '../../foundation/concurrency/pendingRequests.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { log } from '../util/api/logging.ts';
import { jsonRpc, type RpcMessage, type RpcNotification, type RpcRequest, type RpcResponse } from '../../contracts/server/jsonRpc.ts';
import type { SdkClientOptions } from "./sdkClient/sdkClientOptions.ts";
export type { SdkClientOptions } from "./sdkClient/sdkClientOptions.ts";

import type { EventHandler } from "./sdkClient/eventHandler.ts";

/** SDK 客户端：请求-响应 + 服务端通知订阅（生成的 SDK 直接接这两个能力）。 */
export class SdkClient {
  /** 是否已关闭：关闭后的 call 立即失败，不再挂起到超时。 */
  private closed = false;

  /** 等待响应的请求表：请求 id → 收尾通道（超时 / 连接关闭都会移出）。 */
  private readonly pending = new PendingRequests<number, RpcResponse>();
  /** 通知订阅表：事件名 → 处理器集合。 */
  private readonly handlers = new Map<string, Set<EventHandler>>();
  /** 连接就绪 Promise（构造期开始握手，socket open 后 resolve）。 */
  private readonly opened: Promise<void>;
  /** 下一个请求 id（自增，用于 JSON-RPC 响应关联）。 */
  private nextId = 1;

  /**
   * 创建 SDK 客户端并绑定 socket 生命周期与消息分发。
   * @param options 客户端选项（socket 与请求超时），同时作为参数属性持有为实例字段
   */
  public constructor(private readonly options: SdkClientOptions) {
    this.opened = this.bindSocket(options.socket);
  }

  /**
   * 连接就绪。
   * @returns socket open 后 resolve；连接出错则 reject。
   */
  public ready(): Promise<void> {
    return this.opened;
  }

  /**
   * 发起 RPC 调用。
   * @param method 服务端 RPC 方法名。
   * @param params 方法参数对象。
   * @returns 服务端 result；RPC error 或超时则抛错。
   */
  public async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    await this.opened;
    if (this.closed) {
      throw new AttestError(ErrorCode.NOT_READY, 'SDK 连接已关闭');
    }
    const id = this.nextId;
    this.nextId += 1;
    const response = await new Promise<RpcResponse>((resolve, reject) => {
      this.pending.register(
        id,
        { resolve, reject },
        {
          ms: this.options.timeoutMs ?? 30000,
          onTimeout: (handlers) => handlers.reject?.(new Error(`SDK 请求超时: ${String(method)}`)),
        },
      );
      // 2026-11-11 审计 P3：send 同步抛出时 pending 条目要立即摘除（否则滞留到超时）。
      try {
        this.options.socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      } catch (error) {
        this.pending.fail(id, error instanceof Error ? error : new Error(String(error)));
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    if (response.error !== undefined) {
      throw new AttestError(ErrorCode.NETWORK_ERROR, `RPC 错误 ${String(response.error.code)}: ${String(response.error.message)}`);
    }
    return response.result as T;
  }

  /**
   * 订阅服务端通知，返回取消订阅函数。
   * @param event 通知方法名（如 'memory.changed'）。
   * @param handler 通知处理器（接收通知 params）。
   * @returns 取消订阅函数（调用后该处理器不再接收事件）。
   */
  public on(event: string, handler: EventHandler): () => void {
    const handlers = this.handlers.get(event) ?? new Set<EventHandler>();
    handlers.add(handler);
    this.handlers.set(event, handlers);
    return () => {
      handlers.delete(handler);
    };
  }

  /**
   * 关闭连接（挂起请求立即失败）。
   * @returns 无返回值。
   */
  public close(): void {
    // 置位是 `call` 快速失败（不挂起到超时）的唯一依据；漏置位会让关闭后的调用白等 30s。
    this.closed = true;
    this.pending.failAll(new Error(`SDK 连接已关闭`));
    this.handlers.clear();
    this.options.socket.close();
  }

  /**
   * 绑定 socket 生命周期与消息。
   * @param socket 底层 socket（open / error / message / close 四事件）。
   * @returns 连接就绪 Promise（open 时 resolve，error 时 reject）。
   */
  private bindSocket(socket: SdkSocket): Promise<void> {
    const opened = new Promise<void>((resolve, reject) => {
      let settled = false;
      const settle = (error?: unknown): void => {
        if (settled) return;
        settled = true;
        if (error === undefined) resolve();
        else reject(error instanceof Error ? error : new Error(String(error)));
      };
      socket.onOpen(() => settle());
      // 握手前即失败（如 401 upgrade 被拒）走 onError 自然收尾；但若 socket 先 close 再 error
      // （或只 close），旧实现从不兑现 `opened` ⇒ 所有 `call()` 都卡在 `await this.opened`
      // 上永久挂起（2026-09-26 审计 S14）。close 也必须兑现（按失败计）。
      socket.onError((error) => settle(error));
      // **单一 onClose 注册**（2026-11-07 判据抓获）：默认实现的 onClose 是「最后一次注册
      // 生效」语义——若此处与挂起清理分两次注册，后者会覆盖前者，S14 的「close 兑现
      // opened」静默失效（应用侧原实现即带此病，判据首跑挂起 30s 当场暴露）。
      socket.onClose(() => {
        settle(new Error(`SDK 连接在就绪前关闭`));
        this.pending.failAll(new Error(`SDK 连接已关闭`));
      });
      socket.onMessage((text) => this.handleMessage(text));
    });
    // 未加 catch 时，若没有 in-flight 调用，`opened` 的拒绝会变成 unhandledRejection
    // （Node 22 默认终止进程）。这里显式吞掉——真正的调用方在 `call()` 里 await 得到同一拒绝。
    void opened.catch(() => undefined);
    return opened;
  }

  /**
   * 处理入站消息：响应按 id 关联，通知分发给订阅者。
   * @param text 原始消息文本（JSON-RPC 帧）。
   * @returns 无返回值。
   */
  private handleMessage(text: string): void {
    const message = jsonRpc.parse(text);
    if (message === undefined) {
      return;
    }
    if (this.isResponse(message)) {
      // 2026-11-07 审计 P2：字符串 id 用 Number() 归一会得到 NaN，settle(NaN) 静默丢响应。
      // 非有限 id 明确告警并丢弃（无法安全回包），不再假装已结算。
      const numericId = typeof message.id === 'number' ? message.id : Number(message.id);
      if (!Number.isFinite(numericId)) {
        log.warn('sdk.response.bad_id', { id: String(message.id) });
        return;
      }
      this.pending.settle(numericId, message);
      return;
    }
    this.dispatch(message);
  }

  /**
   * 是否为响应（有 id 无 method）。
   * @param message 已解析的 RPC 消息。
   * @returns 是响应返回 true（类型收窄为 RpcResponse）。
   */
  private isResponse(message: RpcMessage): message is RpcResponse {
    return 'id' in message && !('method' in message);
  }

  /**
   * 分发通知给订阅者。
   * @param message 通知消息（已由 `isResponse` 收窄：必含 method）。
   * @returns 无返回值。
   */
  private dispatch(message: RpcRequest | RpcNotification): void {
    const handlers = this.handlers.get(message.method);
    if (handlers === undefined) {
      return;
    }
    for (const handler of handlers) {
      handler((message.params ?? {}) as Record<string, unknown>);
    }
  }
}
