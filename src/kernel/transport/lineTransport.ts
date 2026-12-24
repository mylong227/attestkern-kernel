import { jsonRpc } from '../../contracts/server/jsonRpc.ts';
import { log } from '../util/api/logging.ts';
import type { RpcMessage } from '../../contracts/ports/server/rpcMessage.ts';
import type { Transport } from '../../contracts/ports/server/transport.ts';

export type { Transport } from '../../contracts/ports/server/transport.ts';

/**
 * 行式 JSON 传输（stdio / 管道通用）。
 *
 * 2026-11-12 审计 P1（M50 生命周期统一）：此前无 EOF/关闭语义——对端关闭 stdin 后
 * 什么都不发生，挂起审批等满超时窗口、在跑回合继续跑；而 ACP 孪生传输有完整生命周期
 * （EOF → onClose → fail-closed 结算）。两份行式传输必然漂移，现在对齐：
 * `setOnAllClientsGone`（EOF 回调）+ 解析收敛到共享 `jsonRpc.parse`（严格形状）+ 坏帧留痕。
 */
export class LineTransport implements Transport {
  /** 单行字符上限（8 MiB）：超限即视为帧攻击，断开传输而不是整行解析。 */
  public static readonly MAX_LINE_CHARS = 8 * 1024 * 1024;
  /** 订阅前的入站消息缓冲（onMessage 注册时回放）。 */
  private readonly queue: RpcMessage[] = [];
  /** 入站消息回调（AppServer 注册）。 */
  private callback: ((message: RpcMessage) => void) | undefined;
  /** EOF（对端关闭读端）回调。 */
  private clientsGoneHandler: (() => void) | undefined;
  /** 是否已到达 EOF。 */
  private closed = false;

  /** 构造传输（stdin/stdout 或可编程双端）。 */
  public constructor(
    /** 逐行读取源（收到一行即回调；只在构造期被消费）。 */
    readLine: (onLine: (line: string) => void) => void,
    /** 行写出目标（参数属性，实例字段 `writeLine`）。 */
    private readonly writeLine: (line: string) => void,
    /** EOF 通知源（可选）：流关闭/读端结束时回调一次。 */
    onClose?: (onClose: () => void) => void,
  ) {
    // 先登记 EOF 回调再消费输入：读源可能在构造期就同步给出坏帧/EOF
    // （旧顺序会把「构造期到达的 EOF」丢掉，只留 closed=true）。
    if (onClose !== undefined) {
      onClose(() => this.fireClientsGone());
    }
    readLine((line) => {
      if (line.length > LineTransport.MAX_LINE_CHARS) {
        // readline 已把整行读进内存；这里只能拒绝继续解析并显式断开，避免 JSON.parse 放大。
        log.error('lineTransport.frame.oversized', { chars: line.length, limit: LineTransport.MAX_LINE_CHARS });
        this.fireClientsGone();
        return;
      }
      const trimmed = line.trim();
      if (trimmed === '') return;
      const message = jsonRpc.parse(trimmed);
      if (message === undefined) {
        // 2026-11-12 审计（M50）：坏帧留痕——静默吞掉让「对端混入 banner」变成无诊断的挂死。
        log.warn('lineTransport.frame.malformed', { bytes: trimmed.length, head: trimmed.slice(0, 60) });
        return;
      }
      if (this.callback !== undefined) {
        this.callback(message);
      } else {
        this.queue.push(message);
      }
    });
  }

  /**
   * 发送消息。
   * @param message 待发送的 RPC 消息（JSON 序列化为一行）。
   * @returns 无返回值。
   */
  public send(message: RpcMessage): void {
    this.writeLine(JSON.stringify(message));
  }

  /**
   * 订阅消息（缓冲的会先回放）。
   * @param callback 入站消息回调（重复注册以最后一次为准）。
   * @returns 无返回值。
   */
  public onMessage(callback: (message: RpcMessage) => void): void {
    this.callback = callback;
    for (const buffered of this.queue) {
      callback(buffered);
    }
    this.queue.length = 0;
  }

  /**
   * 订阅 EOF（对端关闭读端）：调用方据此 fail-closed 结算挂起审批/取消在跑回合。
   * @param callback EOF 回调（已 EOF 时在下一次微任务立即回调）。
   * @returns 无返回值。
   */
  public setOnAllClientsGone(callback: () => void): void {
    if (this.closed) {
      queueMicrotask(callback);
      return;
    }
    this.clientsGoneHandler = callback;
  }

  /** 触发 EOF 回调（一次性）。 */
  private fireClientsGone(): void {
    if (this.closed) return;
    this.closed = true;
    this.clientsGoneHandler?.();
  }
}
