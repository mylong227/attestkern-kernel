import http from 'node:http';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import type { HostAuthGuard } from '../../contracts/ports/host/hostAuthGuard.ts';
import { LoopbackHost } from '../../foundation/loopbackHost.ts';
import { AgUiEventStream } from './aguiEventStream.ts';
import type { AgUiAgentRunner } from './aguiProtocol/agUiAgentRunner.ts';
import type { AgUiEvent } from './aguiProtocol/agUiEvent.ts';
import type { AgUiHttpServerOptions } from './aguiProtocol/agUiHttpServerOptions.ts';
import type { AgUiRunInput } from './aguiProtocol/agUiRunInput.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 默认请求体上限（1 MiB）。 */
const DEFAULT_MAX_BODY_BYTES = 1_048_576;
/** 读请求体超时（毫秒）。 */
const READ_TIMEOUT_MS = 30_000;

/**
 * SSE 慢客户端积压上限（字节，8 MiB；2026-11-10 内存审计）。
 *
 * `res.write` 在慢/不读的客户端上把帧堆进 `ServerResponse` 内部缓冲且无上限；
 * 与 `WorkbenchServer` 的 8 MiB 口径一致，超限即 abort run 并结束响应。
 */
const MAX_SSE_BACKLOG_BYTES = 8 * 1024 * 1024;

/** 可接受的 AG-UI 运行路径（`/agui` 为简写，`/agui/run` 为规范式）。 */
const RUN_PATHS: ReadonlySet<string> = new Set<string>(['/agui', '/agui/run']);

/** 免鉴权探活路径（只回协议标识，不含任何会话/工作区数据）。 */
const HEALTH_PATH = '/agui/health';

/**
 * AG-UI HTTP/SSE 适配端点（**独立于现有 Web RPC/SSE，不改前端**）。
 *
 * - `POST /agui` / `POST /agui/run`：body 为 `AgUiRunInput`，响应为 `text/event-stream`，
 *   每行 `data: <AgUiEvent JSON>`，以 `RUN_FINISHED` 或 `RUN_ERROR` 收尾。
 * - `GET /agui/health`：探活（免鉴权，只回协议标识）。
 *
 * 运行器由调用方注入（`createRuntime` + `Agent` 的薄包装在组合层完成），本类只负责
 * HTTP 语义、取消传播与 SSE 编码。
 *
 * ## 暴露面纪律（2026-10-27 审计收口，与主 serve 同一套规则）
 *
 * 本端点能驱动 agent 执行任意工具 ⇒ 复用主服务的 `ServerAuthGuard`：
 *  1. 默认只绑回环；**非回环绑定必须配令牌**，否则拒绝启动（fail-closed）；
 *  2. 除探活外一律要求 `Authorization: Bearer <token>`（或 `?token=`）；
 *  3. 带 `Origin` 的浏览器请求必须来自回环页面——任意网页都能向 127.0.0.1 发请求，
 *     CORS 通配（`*`）等于把「驱动 agent」暴露给互联网内容，已移除；仅回环 Origin 回显。
 * 令牌取 `options.token`，缺省回落 `ATTESTKERN_SERVE_TOKEN` 环境变量（与主 serve 共用一把钥匙）。
 */
export class AgUiHttpServer {
  private readonly authorize: AgUiHttpServerOptions['authorize'];
  /** 运行器。 */
  private readonly run: AgUiAgentRunner;
  /** 监听地址。 */
  private readonly hostAddr: string;
  /** 请求体上限（字节）。 */
  private readonly maxBodyBytes: number;
  /** 暴露守卫（令牌鉴权 + Origin 回环校验）。 */
  private readonly guard: HostAuthGuard;
  /** 宿主能力门面（阶段3步骤3.4-c3-g）：鉴权/环境/限额/端口/ID 的统一边。 */
  private readonly host: HostFacade;
  /** 生效连接上限（构造期解析：配置 > env > 数据默认值，非法值当场抛错）。 */
  private readonly maxConnections: number;
  /** 底层 HTTP 服务（listen 后才有值）。 */
  private server: http.Server | undefined;
  /** 在飞的 run 取消器（close() 时逐个 abort，保证「已关闭 ⇒ 不再烧 token」）。 */
  private readonly activeRuns = new Set<AbortController>();

  /**
   * @param options 运行器与可选监听/体积/令牌配置。
   * @param host 宿主能力门面（阶段3步骤3.4-c3-g）：鉴权/环境/限额/端口/ID 经此注入。
   */
  public constructor(options: AgUiHttpServerOptions, host: HostFacade) {
    this.host = host;
    this.authorize = options.authorize;
    this.run = options.run;
    this.hostAddr = options.host ?? '127.0.0.1';
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
    const token = (options.token ?? host.env.raw(host.auth.tokenEnv) ?? '').trim();
    // DNS rebinding 防线：Host 白名单跟随实际绑定地址（通配绑定交给 `'*'`）。
    this.guard = host.auth.create(token, [], host.auth.bindHostAllowList(this.hostAddr));
    // 2026-12-12 CR4：连接上限走统一限额入口（配置 > env > 数据默认值），构造期解析并校验。
    this.maxConnections = host.limits.httpMaxConnections(options.limits);
  }

  /**
   * 在给定端口监听。
   * @param port 端口（0 = 系统分配）。
   * @returns 实际监听端口。
   * @throws 非回环绑定且未配令牌时拒绝启动（fail-closed）；端口占用等 listen 错误原样上抛。
   */
  public async listen(port: number): Promise<number> {
    if (!this.host.auth.isLoopback(this.hostAddr) && this.authorize === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, '非回环 AG-UI 服务需要配置 authorize');
    }
    this.host.auth.assertBindSafe(this.hostAddr, this.guard.enabled ? 'configured' : undefined);
    // 端口 0：先取 Fetch 可连接的临时端口（避免落到 6000 等坏端口）。
    const safePort = port === 0 ? await this.host.ports.acquire(this.hostAddr) : port;
    const server = http.createServer((req, res) => {
      res.on('error', () => {
        // 客户端提前断开（RST/半关闭）时写响应会触发 'error'；Node 22 默认会把无监听的
        // response error 升级为 uncaughtException 终止进程（httpServer.ts 同一课的此处补齐）。
      });
      void this.handleRequest(req, res).catch((error: unknown) => {
        // 顶层兜底：authorize 等注入端口抛错时不得变成未处理 rejection（Node 默认终止进程）。
        const message = error instanceof Error ? error.message : String(error);
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
          res.end(`internal error: ${message}`);
          return;
          // 竞态/集成兜底：本类所有响应头写出点都在自身 try/catch 内收尾（`streamRun` 捕获
          // run 与写帧异常，`readBody` 只 resolve），顶层只在 socket 已被 RST 时才可能抛错。
          /* v8 ignore next 2 */
        }
        res.destroy();
      });
    });
    this.server = server;
    // 2026-11-07 审计 P2：AG-UI 端此前无连接数上限（与 MCP 同型）；采用统一运维限额。
    // 2026-12-12 CR4：改走 `httpMaxConnections`（配置 > env > 数据默认值），不再只读出厂值。
    server.maxConnections = this.maxConnections;
    return await new Promise<number>((resolve, reject) => {
      const onError = (error: Error): void => {
        reject(error);
      };
      server.once('error', onError);
      server.listen(safePort, this.hostAddr, () => {
        server.off('error', onError);
        const address = server.address();
        // 平台保证：TCP 监听成功后 `address()` 恒为 `AddressInfo`（`string | null` 只在
        // Unix socket/已关闭时出现，本类只走 TCP）；`safePort` 回落没有可达来源。
        /* v8 ignore next 1 */
        if (address === null || typeof address !== 'object') return resolve(safePort);
        resolve(address.port);
      });
    });
  }

  /**
   * 关闭监听并 abort 全部在飞 run。
   *
   * 此前实现只 `server.close()`：会等活跃 SSE 连接自然结束，调用方以为已停止、
   * 在跑的 Agent 回合仍在烧 token 且进程退不出去（与 `AppServer.shutdown` 的口径对齐）。
   * @returns 无返回值。
   */
  public close(): void {
    for (const controller of this.activeRuns) {
      controller.abort();
    }
    this.activeRuns.clear();
    // 空闲 keep-alive 立即断；在飞 SSE 连接由上面的 abort 驱动其自然收尾（res.end），
    // 不用 closeAllConnections 硬撕——那会在尾字节写出前掐断 socket。
    this.server?.closeIdleConnections();
    this.server?.close();
    this.server = undefined;
  }

  /**
   * 处理单条 HTTP 请求（鉴权 + 路由 + CORS + 预检）。
   * @param req 入站请求。
   * @param res 响应对象。
   * @returns 处理完成。
   */
  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // 路由按纯路径匹配（查询串不参与；鉴权走 guard.verify 读完整 url 的 ?token=）。
    // 平台保证：node:http 的 `req.url` 恒为非空字符串、`split('?')` 结果至少一项，
    // 两处 `?? ''` 只用于类型收敛。
    /* v8 ignore next 1 */
    const path = (req.url ?? '').split('?')[0] ?? '';
    if (req.method === 'OPTIONS') {
      AgUiHttpServer.writeCors(res, req);
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET' && path === HEALTH_PATH) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, protocol: 'ag-ui' }));
      return;
    }
    if (req.method !== 'POST' || !RUN_PATHS.has(path)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    // 运行路径是唯一的敏感面：令牌鉴权 + 浏览器 Origin 回环校验（探活不校验）。
    if (!this.guard.verify({ url: req.url, headers: req.headers })) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`unauthorized: 需要 Bearer 令牌（或 ?token=），且 Origin 必须来自回环页面`);
      return;
    }
    const body = await this.readBody(req, res);
    if (body === undefined) return;
    let input: AgUiRunInput;
    try {
      const parsed: unknown = JSON.parse(body);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, `body 必须是 JSON 对象`);
      }
      input = parsed as AgUiRunInput;
    } catch (error) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      // 结构不可达：`JSON.parse` 与上面的形状守卫抛出的都是 Error 子类，`String(error)` 臂
      // 只服务 `unknown` 抛出值的类型收窄。
      /* v8 ignore next 1 */
      res.end(`invalid body: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (this.authorize !== undefined && (await this.authorize(req, {
      protocol: 'agui', operation: 'run', sessionId: input.threadId, input,
    })) !== true) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    await this.streamRun(input, req, res);
  }

  /**
   * 执行一次 run 并以 SSE 回写 AG-UI 事件。
   * @param input 运行输入。
   * @param req 入站请求（断开 → 取消）。
   * @param res 响应对象。
   * @returns 流结束。
   */
  private async streamRun(
    input: AgUiRunInput,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const threadId = typeof input.threadId === 'string' ? input.threadId : this.host.ids.next('thread');
    const runId = typeof input.runId === 'string' ? input.runId : this.host.ids.next('run');
    const controller = new AbortController();
    this.activeRuns.add(controller);
    // 2026-11-10 审计：`req` 的 'close' 在请求体读完时就已触发（本方法在 readBody 之后才注册），
    // 监听永远不会因客户端断开而触发 ⇒ run 不取消、继续烧 token。响应对象的 'close' 才代表
    // 连接终止（且未正常写完时才是「中断」）。
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      ...AgUiHttpServer.corsOrigin(req),
    });
    res.flushHeaders();
    const messages = Array.isArray(input.messages) ? input.messages : undefined;
    // 2026-10-29：input.state 此前被忽略；非空对象作为首个 STATE_SNAPSHOT 下发（恢复语义）。
    const initialState =
      typeof input.state === 'object' && input.state !== null && !Array.isArray(input.state)
        ? (input.state as Readonly<Record<string, unknown>>)
        : undefined;
    const stream = new AgUiEventStream({
      threadId,
      runId,
      messages,
      ...(initialState !== undefined ? { initialState } : {}),
    });
    try {
      const events = this.run(input, controller.signal);
      for await (const event of stream.run(events, controller.signal)) {
        AgUiHttpServer.writeSse(res, event);
        if (res.writableLength > MAX_SSE_BACKLOG_BYTES) {
          // 慢客户端：断开而不是无限缓冲（EventSource 会自动重连）。
          controller.abort();
          break;
        }
      }
    } catch (error) {
      AgUiHttpServer.writeSse(res, {
        type: 'RUN_ERROR',
        message: error instanceof Error ? error.message : String(error),
        code: 'RUN_ERROR',
        timestamp: Date.now(),
      });
    } finally {
      this.activeRuns.delete(controller);
      if (!res.writableEnded) res.end();
    }
  }

  /**
   * 读取请求体（体积上限 + 读超时，超限返回 413 并 resolve undefined）。
   * @param req 入站请求。
   * @param res 响应对象。
   * @returns 请求体文本；失败/超限为 undefined。
   */
  private async readBody(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<string | undefined> {
    return await new Promise<string | undefined>((resolve) => {
      const chunks: Buffer[] = [];
      let received = 0;
      let settled = false;
      const timer = setTimeout(() => {
        // 竞态兜底：`finish()` 会 `clearTimeout`，超时回调只在「尚未 settle」时排队执行，
        // 这里的 `settled` 早返回没有确定性触发路径（Node 不保证已清除的 timer 一定不回调）。
        /* v8 ignore next 1 */
        if (settled) return;
        settled = true;
        res.writeHead(408, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('read timeout');
        resolve(undefined);
      }, READ_TIMEOUT_MS);
      const finish = (value: string | undefined): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      req.on('data', (chunk: Buffer) => {
        if (settled) return;
        received += chunk.length;
        if (received > this.maxBodyBytes) {
          res.writeHead(413, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('body too large');
          req.resume();
          finish(undefined);
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => finish(undefined));
      // 2026-12-12 CR2 L1：客户端在读完 body 前断开时立即结算（与 MCP 孪生 reader 同口径），
      // 否则 Promise/缓冲/30s 定时器会一直挂着。
      req.on('aborted', () => finish(undefined));
      req.on('close', () => finish(undefined));
    });
  }

  /**
   * 写一条 SSE 事件。
   * @param res 响应对象。
   * @param event AG-UI 事件。
   * @returns 无返回值。
   */
  private static writeSse(res: http.ServerResponse, event: AgUiEvent): void {
    // 结构不可达：所有写帧点都在 `streamRun` 的 try/finally 内，`res.end()` 只在 `finally`
    // 与顶层兜底（headers 已发分支）里发生，写帧时响应必然未结束。
    /* v8 ignore next 1 */
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  /**
   * 计算 SSE 响应的 CORS 回显头（仅回环 Origin；外部 Origin 一律不给 allow-origin，
   * 防「任意网页跨源读取 agent 输出」）。
   * @param req 入站请求。
   * @returns 可展开进 writeHead 的头（无跨源时为空对象）。
   */
  private static corsOrigin(req: http.IncomingMessage): Record<string, string> {
    const origin = req.headers['origin'];
    if (typeof origin !== 'string' || origin === '') return {};
    try {
      const url = new URL(origin);
      if (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        LoopbackHost.isLoopback(url.hostname)
      ) {
        return { 'access-control-allow-origin': origin };
      }
    } catch {
      // 非法 Origin：不回显。
    }
    return {};
  }

  /**
   * 写 CORS 预检响应头（仅回环 Origin 回显；外部 Origin 不给任何跨源许可）。
   * @param res 响应对象。
   * @param req 入站请求（读 Origin）。
   * @returns 无返回值。
   */
  private static writeCors(res: http.ServerResponse, req: http.IncomingMessage): void {
    const origin = AgUiHttpServer.corsOrigin(req);
    if (origin['access-control-allow-origin'] === undefined) return;
    res.setHeader('access-control-allow-origin', origin['access-control-allow-origin']);
    res.setHeader('access-control-allow-methods', 'POST, GET, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type, authorization');
  }
}
