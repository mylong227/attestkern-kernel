import { createInterface } from 'node:readline';
import { jsonRpc, log } from '../../kernel/protocolsSupport.ts';
import type { RpcMessage } from '../../kernel/protocolsSupport.ts';

/** ACP 传输端口：JSON-RPC 消息的双向收发（stdio / 内存测试替身）。 */
export interface AcpTransport {
  /**
   * 发送一条 JSON-RPC 消息。
   * @param message 待发送消息（请求/响应/通知）。
   */
  send(message: RpcMessage): void;
  /**
   * 订阅入站消息。
   * @param callback 收到消息时的回调。
   */
  onMessage(callback: (message: RpcMessage) => void): void;
  /**
   * 可选：订阅传输关闭（stdin EOF / 进程断开）。
   * @param callback 关闭回调。
   */
  onClose?(callback: () => void): void;
  /** 可选：主动关闭传输。 */
  close?(): void;
}

/** 出站缓冲上限（字节）：慢读者不背压时宁可断连也不无界缓冲（与 WS/SSE 8 MiB 惯例对齐）。 */
const MAX_BACKLOG_BYTES = 8 * 1024 * 1024;

/**
 * ACP stdio 传输：**换行分隔的 JSON-RPC**（每行一条消息），只写 stdout、只读 stdin。
 *
 * 协议输出绝不能混入日志/横幅：所有诊断信息必须走 stderr，否则编辑器解析器会因
 * 一行非 JSON 内容直接断开连接。
 *
 * 2026-11-12 审计（M50 生命周期统一）三处补齐：
 * 1. **EPIPE 守卫**——对端死亡后 `stdout.write` 是 uncaughtException（会把宿主进程
 *    一起带走；MCP 侧 S6 已修同型，此处补齐）；
 * 2. **坏帧不再静默吞**——stderr 留痕（「静默 ≠ 不可见」，与 WS 编解码 1002/1007 口径一致）；
 * 3. **出站背压上限**——`writableLength` 超限断连（慢读者不再无界缓冲）。
 */
export class AcpStdioTransport implements AcpTransport {
  /** 订阅前收到的入站消息（onMessage 注册时回放）。 */
  private readonly queue: RpcMessage[] = [];
  /** 入站消息回调。 */
  private callback: ((message: RpcMessage) => void) | undefined;
  /** 传输关闭回调集合。 */
  private readonly closeHandlers: (() => void)[] = [];
  /** 是否已关闭。 */
  private closed = false;
  /** 行读取器（stdin）。 */
  private readonly reader: ReturnType<typeof createInterface>;

  /**
   * @param input 入站流（缺省 process.stdin）。
   * @param output 出站流（缺省 process.stdout）。
   */
  public constructor(
    input: NodeJS.ReadableStream = process.stdin,
    private readonly output: NodeJS.WritableStream = process.stdout,
  ) {
    this.reader = createInterface({ input, crlfDelay: Infinity });
    this.reader.on('line', (line) => this.onLine(line));
    this.reader.on('close', () => this.fireClose());
    // EPIPE / 流错误守卫：对端已死时写 stdout 若无监听即 uncaughtException（宿主进程被带走）。
    input.on('error', (error: Error) => {
      log.warn('acp.transport.input.error', { error: error.message });
      this.fireClose();
    });
    (this.output as NodeJS.WriteStream).on?.('error', (error: Error) => {
      log.warn('acp.transport.output.error', { error: error.message });
      this.fireClose();
    });
  }

  /**
   * 发送一条消息（JSON + 换行）。
   *
   * 出站带背压上限：缓冲超 8 MiB 视为对端失去消费能力，断连（fail-closed）而非无界缓冲。
   * @param message JSON-RPC 消息。
   * @returns 无返回值。
   */
  public send(message: RpcMessage): void {
    if (this.closed) return;
    const writable = this.output as NodeJS.WriteStream & { writableLength?: number };
    if (typeof writable.writableLength === 'number' && writable.writableLength > MAX_BACKLOG_BYTES) {
      log.warn('acp.transport.backlog.overflow', { writableLength: writable.writableLength });
      this.close();
      return;
    }
    this.output.write(`${JSON.stringify(message)}\n`);
  }

  /**
   * 订阅入站消息（缓冲消息先回放）。
   * @param callback 消息回调（重复注册以最后一次为准）。
   * @returns 无返回值。
   */
  public onMessage(callback: (message: RpcMessage) => void): void {
    this.callback = callback;
    for (const message of this.queue) callback(message);
    this.queue.length = 0;
  }

  /**
   * 订阅关闭（已关闭时在下一次微任务立即回调）。
   * @param callback 关闭回调。
   * @returns 无返回值。
   */
  public onClose(callback: () => void): void {
    if (this.closed) {
      queueMicrotask(callback);
      return;
    }
    this.closeHandlers.push(callback);
  }

  /** 关闭传输（停止读取 stdin，并触发关闭回调）。     * @returns 无返回值。
   */
  public close(): void {
    this.reader.close();
    this.fireClose();
  }

  /**
   * 处理一行输入：解析失败/非 JSON-RPC 结构 → stderr 留痕后丢弃。
   *
   * 2026-11-12 审计 P1（M50）：静默吞掉会让「客户端 banner 混进协议流」变成
   * 「agent 看似挂死且无任何诊断线索」——坏帧必须可见。
   * @param line 原始文本行。
   * @returns 无返回值。
   */
  private onLine(line: string): void {
    const trimmed = line.trim();
    if (trimmed === '') return;
    const message = jsonRpc.parse(trimmed);
    if (message === undefined) {
      log.warn('acp.frame.malformed', {
        bytes: trimmed.length,
        head: trimmed.slice(0, 60),
      });
      return;
    }
    if (this.callback !== undefined) {
      this.callback(message);
      return;
    }
    this.queue.push(message);
  }

  /** 标记关闭并一次性触发关闭回调。     * @returns 无返回值。
   */
  private fireClose(): void {
    if (this.closed) return;
    this.closed = true;
    const handlers = this.closeHandlers.splice(0, this.closeHandlers.length);
    for (const handler of handlers) handler();
  }
}
