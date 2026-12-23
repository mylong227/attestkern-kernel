import type { RpcNotification } from '../../../contracts/server/jsonRpc.ts';

/** 订阅回调。 */
export interface McpSubscriptionHandlers {
  /** 收到该订阅的通知（ack 之后的业务通知）。 */
  readonly onNotification?: ((notification: RpcNotification) => void) | undefined;
  /** 服务端优雅关闭订阅（收到完成响应）。 */
  readonly onClose?: ((result: unknown) => void) | undefined;
}
