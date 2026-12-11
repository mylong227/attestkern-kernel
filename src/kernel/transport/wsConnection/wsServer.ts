import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WsConnection } from "./wsConnection.ts";

export class WsServer {
  /** 活跃 socket（含已 upgrade 的）。server.closeAllConnections 覆盖不到 upgrade 后的 socket，
   *  故在此单独登记，供 HttpServer.close() 强制断开——否则关闭时会永久挂起。 */
  private readonly sockets = new Set<Duplex>();

  public constructor(
    httpServer: Server,
    /** 新连接回调（连接建立即通知外部接管消息处理）。 */
    private readonly onConnection: (connection: WsConnection) => void,
    /**
     * 升级前的鉴权裁决（可选）：返回 false 即以 401 拒绝握手。
     * 与 HTTP 路由共用同一守卫（`ServerAuthGuard.verify`），避免「HTTP 设了鉴权、WS 却裸奔」。
     */
    private readonly authorize?: ((request: IncomingMessage) => boolean) | undefined,
  ) {
    // 第三个参数 `head` 是 upgrade 事件随请求一并到达的首批字节：Node **不会**再经 'data'
    // 重投这些字节，不传就会丢掉「握手与首帧同段到达」的消息（客户端永远等不到响应）。
    httpServer.on('upgrade', (request, socket, head) => this.upgrade(request, socket, head));
  }

  /**
   * 强制断开全部已建立的 WebSocket 连接（服务关闭时调用，幂等）。
   * @returns 无返回值。
   */
  public closeAll(): void {
    for (const socket of this.sockets) {
      try {
        socket.destroy();
      // 平台防御：Node 的 socket.destroy() 对已销毁/已断开 socket 不抛错，catch 仅为极端平台差异兜底。
      /* v8 ignore next 3 */
      } catch {
        // 已断开：忽略
      }
    }
    this.sockets.clear();
  }

  /**
   * 握手（RFC6455）。
   * @param request 升级请求（校验 URL、Upgrade / Sec-WebSocket-Version 与 Sec-WebSocket-Key）。
   * @param socket 待升级的 socket（校验失败直接销毁）。
   * @param head 随 upgrade 事件一并到达的首批字节（可能已含完整首帧）。
   * @returns 无返回值（成功后构造 WsConnection 交外部接管）。
   */
  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const key = WsServer.headerValue(request, 'sec-websocket-key');
    // 只比**路径**：查询串要留给鉴权守卫读 `?token=`（浏览器/EventSource 类客户端无法设头）。
    // 旧实现用 `request.url !== '/ws'` 精确比较 ⇒ 任何带查询串的升级请求都被静默 destroy，
    // 客户端只看到「WebSocket 错误」（2026-10-27 冒烟实测）。
    // 结构不可达：request.url 恒为 string（Node 保证），split 结果恒有首元素。
    /* v8 ignore next 3 */
    const path = (request.url ?? '').split('?')[0] ?? '';
    if (path !== '/ws' || key === undefined) {
      socket.destroy();
      return;
    }
    // RFC6455 §4.2.1：`Upgrade` 必须（大小写不敏感）为 websocket，版本必须为 13。
    // 缺任一/版本不符即按 HTTP 语义拒绝——「有 Sec-WebSocket-Key 就 101」会把普通 HTTP
    // 升级请求接成帧连接，客户端等到的却是 101，随后整段协议错位。
    const upgradeHeader = WsServer.headerValue(request, 'upgrade');
    const version = WsServer.headerValue(request, 'sec-websocket-version');
    if (upgradeHeader?.trim().toLowerCase() !== 'websocket' || version === undefined) {
      WsServer.refuse(socket, '400 Bad Request');
      return;
    }
    if (version.trim() !== '13') {
      WsServer.refuse(socket, '426 Upgrade Required', 'Sec-WebSocket-Version: 13\r\n');
      return;
    }
    if (this.authorize !== undefined && !this.authorize(request)) {
      // 鉴权失败：按 HTTP 语义回 401（而非静默 destroy），让客户端能区分「没权限」与「网络断了」。
      WsServer.refuse(socket, '401 Unauthorized');
      return;
    }
    const accept = WsConnection.webSocketAcceptKey(key);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const authHeader =
      typeof request.headers['authorization'] === 'string'
        ? request.headers['authorization']
        : undefined;
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    const connection = new WsConnection(socket, authHeader, 'server', head);
    this.onConnection(connection);
    // 必须在 onConnection 注册 onMessage 之后 flush：否则构造期缓冲的首帧会落进默认空回调而被丢弃。
    connection.flush();
  }

  /**
   * 读取单值请求头。
   *
   * Node 用 string[] 表达重复头；重复的 `Sec-WebSocket-Key` / `Upgrade` / 版本头是
   * 非法握手，按缺失处理（fail-closed），不做「取第一个」的猜测。
   * @param request 升级请求。
   * @param name 小写头名。
   * @returns 头值；缺失或重复时 undefined。
   */
  private static headerValue(request: IncomingMessage, name: string): string | undefined {
    const raw = request.headers[name];
    return typeof raw === 'string' ? raw : undefined;
  }

  /**
   * 回一个不可升级的 HTTP 应答并断开（400 / 401 / 426 共用）。
   * @param socket 待升级的 socket。
   * @param statusLine HTTP 状态行（如 `400 Bad Request`）。
   * @param extraHeaders 额外响应头（每行以 CRLF 结尾；缺省空串）。
   * @returns 无返回值。
   */
  private static refuse(socket: Duplex, statusLine: string, extraHeaders = ''): void {
    socket.write(
      `HTTP/1.1 ${statusLine}\r\nConnection: close\r\n${extraHeaders}Content-Length: 0\r\n\r\n`,
    );
    socket.destroy();
  }
}
