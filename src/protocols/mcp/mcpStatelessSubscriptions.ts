/**
 * MCP 2026-07-28 无状态客户端的订阅回路（`subscriptions/listen`）。
 *
 * 负责在途订阅的登记、ack 超时、通知/关闭响应路由与取消；JSON-RPC id 由客户端统一分配，
 * 以保持普通请求与订阅共用单调序列。transport 与每请求 `_meta` 构造器由构造注入。
 */
import type { RpcMessage, RpcNotification, RpcResponse, Transport } from '../../kernel/protocolsSupport.ts';
import { jsonRpc, KernelTexts } from '../../kernel/protocolsSupport.ts';
import type { McpSubscriptionFilter } from '../../contracts/ports/mcp/mcpProtocolTypes.ts';
import { McpProtocol } from './mcpProtocol.ts';
import type { McpStatelessRequestMeta } from './mcpStatelessRequestMeta.ts';

/** 订阅回调。 */
export interface McpSubscriptionHandlers {
  /** 收到该订阅的通知（ack 之后的业务通知）。 */
  readonly onNotification?: ((notification: RpcNotification) => void) | undefined;
  /** 服务端优雅关闭订阅（收到完成响应）。 */
  readonly onClose?: ((result: unknown) => void) | undefined;
}

/** 已建立的订阅句柄。 */
export interface McpSubscription {
  /** subscriptionId（listen 请求的 JSON-RPC id）。 */
  readonly id: number | string;
  /** 服务端 ack 的过滤条件（可能比请求的少）。 */
  readonly acknowledged: McpSubscriptionFilter;
  /**
   * 结束订阅（发 `notifications/cancelled`）。
   * @returns 无返回值。
   */
  close(): void;
}

/** 在途订阅（ack 前的 Promise 与定时器）。 */
interface PendingSubscription {
  /** ack 兑现器。 */
  readonly resolve: (filter: McpSubscriptionFilter) => void;
  /** ack 失败器。 */
  readonly reject: (error: Error) => void;
  /** ack 超时定时器。 */
  readonly timer: ReturnType<typeof setTimeout>;
  /** 订阅回调。 */
  readonly handlers: McpSubscriptionHandlers;
  /** 是否已结束。 */
  closed: boolean;
}

/**
 * 无状态客户端的订阅登记表与通知分发器。
 */
export class McpStatelessSubscriptions {
  /** subscriptionId → 在途订阅。 */
  private readonly pending = new Map<string, PendingSubscription>();

  /**
   * @param transport 传输层（发送 listen/cancel）。
   * @param meta 每请求 `_meta` 构造器。
   * @param timeoutMs ack 超时（毫秒）。
   */
  public constructor(
    private readonly transport: Transport,
    private readonly meta: McpStatelessRequestMeta,
    private readonly timeoutMs: number,
  ) {}

  /**
   * 打开一条订阅：登记 ack 等待 → 发送 listen 请求 → 等待 ack。
   * @param id 订阅 id（listen 请求的 JSON-RPC id）。
   * @param filter 订阅过滤条件。
   * @param handlers 通知/关闭回调。
   * @returns 已 ack 的订阅句柄（ack 超时/关闭时 reject）。
   */
  public async open(
    id: number,
    filter: McpSubscriptionFilter,
    handlers: McpSubscriptionHandlers,
  ): Promise<McpSubscription> {
    const key = McpStatelessSubscriptions.keyOf(id);
    const ack = this.awaitAck(key, id, handlers);
    this.transport.send({
      jsonrpc: '2.0',
      id,
      method: McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN,
      params: {
        notifications: { ...filter },
        _meta: this.meta.build(),
      },
    } satisfies RpcMessage);
    const acknowledged = await ack;
    return {
      id,
      acknowledged,
      close: () => this.cancel(id),
    };
  }

  /**
   * 关闭一条订阅（发 `notifications/cancelled`）。
   * @param id subscriptionId。
   * @returns 无返回值。
   */
  public cancel(id: number | string): void {
    const key = McpStatelessSubscriptions.keyOf(id);
    const subscription = this.pending.get(key);
    if (subscription !== undefined) {
      this.pending.delete(key);
      clearTimeout(subscription.timer);
      subscription.closed = true;
    }
    this.transport.send(
      jsonRpc.notify(McpProtocol.NOTIFICATION_CANCELLED, { requestId: id }),
    );
  }

  /**
   * 失败全部在途订阅（客户端关闭时调用）。
   * @param reason 关闭原因。
   * @returns 无返回值。
   */
  public failAll(reason: string): void {
    for (const [key, subscription] of this.pending) {
      this.pending.delete(key);
      clearTimeout(subscription.timer);
      if (!subscription.closed) {
        subscription.closed = true;
        subscription.reject(new Error(reason));
      }
    }
  }

  /**
   * 认领一条订阅的完成响应（服务端优雅关闭）。
   * @param message 入站响应。
   * @returns 属于订阅时为 true（已路由 onClose）；否则 false。
   */
  public acceptResponse(message: RpcResponse): boolean {
    const key = McpStatelessSubscriptions.keyOf(message.id);
    const subscription = this.pending.get(key);
    if (subscription === undefined) return false;
    this.pending.delete(key);
    clearTimeout(subscription.timer);
    subscription.closed = true;
    subscription.handlers.onClose?.(message.result);
    return true;
  }

  /**
   * 路由一条订阅通知：ack 兑现等待，其余交给订阅回调。
   * @param message 入站通知。
   * @returns 无返回值。
   */
  public acceptNotification(message: RpcNotification): void {
    const params = message.params ?? {};
    const meta = params['_meta'];
    const subscriptionId =
      typeof meta === 'object' && meta !== null
        ? (meta as Record<string, unknown>)[McpProtocol.META_SUBSCRIPTION_ID]
        : undefined;
    if (typeof subscriptionId !== 'number' && typeof subscriptionId !== 'string') return;
    const subscription = this.pending.get(McpStatelessSubscriptions.keyOf(subscriptionId));
    if (subscription === undefined) return;
    if (message.method === McpProtocol.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED) {
      clearTimeout(subscription.timer);
      const filter = params['notifications'];
      subscription.resolve(
        typeof filter === 'object' && filter !== null ? (filter as McpSubscriptionFilter) : {},
      );
      return;
    }
    subscription.handlers.onNotification?.(message);
  }

  /**
   * 登记 ack 等待（超时即 reject 并移除）。
   * @param key Map 键。
   * @param id 订阅 id（错误文案用）。
   * @param handlers 通知/关闭回调。
   * @returns ack 结果。
   */
  private awaitAck(
    key: string,
    id: number,
    handlers: McpSubscriptionHandlers,
  ): Promise<McpSubscriptionFilter> {
    return new Promise<McpSubscriptionFilter>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(KernelTexts.get('mcpStatelessClient.timer.text.1', { arg0: String(id) })));
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(key, {
        resolve,
        reject,
        timer,
        handlers,
        closed: false,
      });
    });
  }

  /**
   * Map 键（数字/字符串 id 不混淆）。
   * @param id 请求 id。
   * @returns Map 键。
   */
  private static keyOf(id: number | string): string {
    return `${typeof id}:${String(id)}`;
  }
}
