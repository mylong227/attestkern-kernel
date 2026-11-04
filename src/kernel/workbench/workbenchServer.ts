/**
 * 工作台 HTTP 服务器（m6-workbench-bridge 2/3；加固轮见 git 历史）。
 *
 * 把 `WorkbenchHub` + `StoragePort` + `verifyAuditPack` 摆上线路，UI 侧零内核知识：
 *
 *  - `GET  /health`                       存活探针（免鉴权）；
 *  - `GET  /api/sessions`                 会话列表（hub 注册表 ∪ 可选 discoverSessions 钩子）；
 *  - `GET  /api/sessions/:id/events`      **SSE 直播**：历史回放 → 实时推送；
 *         续传起点 = `Last-Event-ID` 头（浏览器自动重连）或 `?from=<seq>`（**首次连接**——
 *         EventSource 无法在首次连接设头），每事件 `id:seq` / `event:<type>` / `data:<json>`，
 *         流首行带 `retry: 3000` 提示浏览器重连间隔；
 *  - `GET  /api/sessions/:id/state`       一次投影快照（`projectSession`，含挂起提问）；
 *  - `POST /api/sessions/:id/answers`     回答挂起提问（body: `{answers: AskAnswer[]}`；无 pending → 409）；
 *  - `POST /api/audit/verify`             审计包离线复核（body: `{pack, trustStore?}` → `AuditPackVerdict`）。
 *
 * 鉴权：复用 `ServerAuthGuard`（Bearer / `?token=` / cookie——**EventSource 无法设头，
 * 浏览器 SSE 用 `?token=`**；令牌缺省回落 `OMNI_SERVE_TOKEN`）；非回环绑定必须配令牌。
 * CORS：默认回环 origin 回显（同 MCP 服务端口径，`corsOrigin: 'loopback'`），可显式配
 * 精确 origin 或 `'*'`；OPTIONS 预检免鉴权（浏览器预检不带凭据），实际请求仍全量鉴权。
 * 加固：`close()` 先优雅结束全部活跃 SSE 再关 socket（node:http 的 close 会等连接，
 * 不结束 SSE 服务器永远关不掉）；请求体 1 MiB 上限（413）；坏 JSON 400（不落 500）。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { ServerAuthGuard } from '../security/serverAuthGuard.ts';
import { verifyAuditPack } from '../receipts/auditPack.ts';
import type { AuditPack, AuditPackVerdict } from '../../contracts/ports/receipts/auditPack.ts';
import type { AskAnswer } from '../../contracts/ports/runtime/userResponder/askAnswer.ts';
import type { StoragePort } from '../../contracts/ports/memory/storage.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import { WorkbenchHub } from './workbenchHub.ts';
import { mergeEvents, projectSession } from './projectSession.ts';
import { log } from '../util/logger.ts';

/** 服务器选项。 */
export interface WorkbenchServerOptions {
  /** 会话历史事实源（SSE 回放与 state 投影用）。 */
  readonly storage: StoragePort;
  /** 监听配置（host 必填；port 0 = 内核分配；token 缺省回落 `OMNI_SERVE_TOKEN`）。 */
  readonly http: { readonly host: string; readonly port: number; readonly token?: string | undefined };
  /** 注入既有 hub（缺省内部新建——要与 `ConfigFactory` 共用时把 `.hub` 同时注入内核配置）。 */
  readonly hub?: WorkbenchHub | undefined;
  /**
   * CORS 允许的 origin（2026-11-04 加固：跨端口浏览器 UI 必需）。
   * `'loopback'`（默认）= 回显回环 origin（localhost/127.0.0.1 任意端口）；
   * 精确字符串 = 只允许该 origin；`'*'` = 全放行（**自担风险**——与令牌鉴权并用时可接受）。
   */
  readonly corsOrigin?: string | undefined;
  /** 历史会话发现钩子（可选）：UI 侧边栏的「过去会话」数据源；缺省只有 hub 所见的活跃会话。 */
  readonly discoverSessions?: (() => Promise<readonly string[]>) | undefined;
}

/** `listen()` 的返回（port 0 时为真实端口）。 */
export interface WorkbenchListenAddress {
  readonly host: string;
  readonly port: number;
  /** 便捷拼装的健康检查 URL。 */
  readonly url: string;
}

const HEARTBEAT_MS = 15_000;
const BODY_LIMIT_BYTES = 1_048_576;
const CORS_LOOPBACK_ECHO = 'loopback';
const SSE_RETRY_MS = 3_000;

/** 带 HTTP 状态的请求错误（handle 的 catch 据此回状态码，不落 500）。 */
class HttpError extends Error {
  public constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export class WorkbenchServer {
  /** 事件扇出 + 提问桥（注入 `ConfigFactory` 的 `events` 与 `userResponder`）。 */
  public readonly hub: WorkbenchHub;
  private readonly storage: StoragePort;
  private readonly host: string;
  private readonly corsOrigin: string;
  private readonly discoverSessions: (() => Promise<readonly string[]>) | undefined;
  private readonly guard: ServerAuthGuard;
  private readonly http: Server;
  /** 活跃 SSE 响应（优雅 close：先 end 全部，否则 node:http 的 close 被长连接挂死）。 */
  private readonly activeSse = new Set<ServerResponse>();

  private constructor(options: WorkbenchServerOptions, hub: WorkbenchHub, token: string) {
    this.hub = hub;
    this.storage = options.storage;
    this.host = options.http.host;
    this.corsOrigin = options.corsOrigin ?? CORS_LOOPBACK_ECHO;
    this.discoverSessions = options.discoverSessions;
    this.guard = new ServerAuthGuard(token);
    this.http = createServer((request, response) => {
      response.on('error', () => {
        // 客户端提前断开时写响应会触发 'error'（httpServer.ts 同一课）：无监听会被 Node 22
        // 升级为 uncaughtException；写失败伴随连接死亡，无需上报。
      });
      void this.handle(request, response);
    });
  }

  /**
   * 构造服务器（未 listen；生命周期由调用方控制）。
   * @param options 选项。
   * @returns 服务器实例（`.hub` 供内核配置注入 `events` 与 `userResponder`）。
   */
  public static create(options: WorkbenchServerOptions): WorkbenchServer {
    const token = options.http.token ?? process.env[ServerAuthGuard.TOKEN_ENV] ?? '';
    return new WorkbenchServer(options, options.hub ?? new WorkbenchHub(), token);
  }

  /**
   * 启动 HTTP 监听（端口 0 由内核分配）。
   * @returns 实际监听地址。
   * @throws Error 非回环绑定且未配令牌时拒绝启动（fail-closed）；端口占用/权限问题时抛可行动消息。
   */
  public async listen(): Promise<WorkbenchListenAddress> {
    ServerAuthGuard.assertBindSafe(this.host, this.guard.enabled ? 'configured' : undefined);
    return new Promise((resolve, reject) => {
      this.http.once('error', reject);
      this.http.listen(0, this.host, () => {
        const address = this.http.address();
        if (address === null || typeof address === 'string') {
          reject(new Error('工作台服务器监听地址异常'));
          return;
        }
        resolve({
          host: address.address,
          port: address.port,
          url: `http://${address.address}:${String(address.port)}/health`,
        });
      });
    });
  }

  /**
   * 关闭（幂等）。**先优雅结束全部活跃 SSE**——node:http 的 close 会等既有连接结束，
   * 长连接不 end 服务器就永远关不掉（真实 UI 常驻 SSE，这是上线必修项）。
   */
  public async close(): Promise<void> {
    for (const response of [...this.activeSse]) response.end();
    this.activeSse.clear();
    return new Promise((resolve, reject) => {
      this.http.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  }

  /** 真实端口（未 listen 时 undefined；port 0 场景由内核分配）。 */
  public port(): number | undefined {
    const address = this.http.address();
    return address === null || typeof address === 'string' ? undefined : address.port;
  }

  // ---- CORS ----

  /** 本请求的 origin 是否在允许集（'loopback' 模式回显回环 origin）。 */
  private originAllowed(origin: string | undefined): boolean {
    if (origin === undefined) return false;
    if (this.corsOrigin === '*') return true;
    if (this.corsOrigin === CORS_LOOPBACK_ECHO) {
      try {
        return ServerAuthGuard.isLoopback(new URL(origin).hostname);
      } catch {
        return false;
      }
    }
    return origin === this.corsOrigin;
  }

  /** 把 CORS 头挂到响应（有 Origin 且被允许时；无 Origin=同源/curl，无需头）。 */
  private applyCors(request: IncomingMessage, response: ServerResponse): void {
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || !this.originAllowed(origin)) return;
    response.setHeader('access-control-allow-origin', this.corsOrigin === '*' ? '*' : origin);
    response.setHeader('vary', 'origin');
    response.setHeader('access-control-allow-credentials', 'true');
  }

  /** OPTIONS 预检（浏览器预检不带凭据，必须免鉴权；实际请求仍全量鉴权）。 */
  private preflight(request: IncomingMessage, response: ServerResponse): void {
    this.applyCors(request, response);
    response.writeHead(204, {
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type, authorization, last-event-id',
      'access-control-max-age': '86400',
    });
    response.end();
  }

  // ---- 请求路由 ----

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;
    try {
      this.applyCors(request, response);
      if (request.method === 'OPTIONS') {
        this.preflight(request, response);
        return;
      }
      if (path === '/health') {
        this.json(response, 200, { ok: true, service: 'omniharness-workbench' });
        return;
      }
      if (!this.guard.verify(request)) {
        this.json(response, 401, { error: '未授权（Bearer / ?token= / cookie）' });
        return;
      }
      if (request.method === 'GET' && path === '/api/sessions') {
        this.json(response, 200, { sessions: await this.sessionList() });
        return;
      }
      const sessionMatch = /^\/api\/sessions\/([^/]+)(\/(events|state|answers))?$/.exec(path);
      if (sessionMatch !== null) {
        const sessionId = decodeURIComponent(sessionMatch[1] ?? '');
        const sub = sessionMatch[3];
        if (sub === undefined && request.method === 'GET') {
          const events = await this.sessionEvents(sessionId);
          this.json(response, 200, projectSession(events, this.hub.pendingAsk(sessionId)));
          return;
        }
        if (sub === 'events' && request.method === 'GET') {
          this.handleEvents(request, response, sessionId, url);
          return;
        }
        if (sub === 'state' && request.method === 'GET') {
          const events = await this.sessionEvents(sessionId);
          this.json(response, 200, projectSession(events, this.hub.pendingAsk(sessionId)));
          return;
        }
        if (sub === 'answers' && request.method === 'POST') {
          const body = (await readJson(request)) as { answers?: AskAnswer[] };
          if (!Array.isArray(body.answers)) {
            throw new HttpError(400, 'body 必须是 {answers: AskAnswer[]}');
          }
          if (!this.hub.answer(sessionId, body.answers)) {
            this.json(response, 409, { error: '该会话没有挂起提问' });
            return;
          }
          this.json(response, 200, { ok: true });
          return;
        }
        // 路径命中但方法不对：405（而不是误导性的 404）。
        throw new HttpError(405, `${String(request.method)} 不适用于 ${path}`);
      }
      if (request.method === 'POST' && path === '/api/audit/verify') {
        const body = (await readJson(request)) as { pack?: AuditPack; trustStore?: Record<string, string> };
        if (body.pack === undefined) {
          throw new HttpError(400, 'body 必须是 {pack, trustStore?}');
        }
        const verdict: AuditPackVerdict = verifyAuditPack(body.pack, body.trustStore);
        this.json(response, 200, verdict);
        return;
      }
      this.json(response, 404, { error: `未知端点 ${path}` });
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (status >= 500) {
        log.warn('workbench.request.failed', { path, error: message });
      }
      this.json(response, status, { error: message });
    }
  }

  /** 会话列表：hub 注册表（live）∪ 可选发现钩子（discovered，进程启动前的历史）。 */
  private async sessionList(): Promise<
    readonly { sessionId: string; source: 'live' | 'discovered'; eventCount?: number; lastSeq?: number; startedAt?: string }[]
  > {
    const live = this.hub.sessionInfos().map((info) => ({
      sessionId: info.sessionId,
      source: 'live' as const,
      eventCount: info.eventCount,
      ...(info.lastSeq !== undefined ? { lastSeq: info.lastSeq } : {}),
      startedAt: info.startedAt,
    }));
    const seen = new Set(live.map((s) => s.sessionId));
    if (this.discoverSessions === undefined) return live;
    try {
      const discovered = await this.discoverSessions();
      const extra = discovered
        .filter((id) => !seen.has(id))
        .map((id) => ({ sessionId: id, source: 'discovered' as const }));
      return [...live, ...extra];
    } catch (error) {
      // 发现钩子是旁路优化：失败不拖垮列表（fail-soft 但不静默）。
      log.warn('workbench.discover.failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return live;
    }
  }

  /** 会话全量事件（storage 历史 ∪ hub 直播缓冲，按 id 去重）。 */
  private async sessionEvents(sessionId: string): Promise<readonly SessionEvent[]> {
    let history: readonly SessionEvent[] = [];
    try {
      history = await this.storage.load(sessionId);
    } catch (error) {
      log.warn('workbench.storage.load_failed', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const live = this.hub.eventsOf(sessionId);
    return live.length > 0 ? mergeEvents(history, live) : history;
  }

  /**
   * SSE：先订阅直播（缓冲在飞事件），再回放历史，去重后冲刷，之后直通推送。
   * 续传起点：`Last-Event-ID` 头（浏览器自动重连）优先，否则 `?from=<seq>`（首次连接）。
   */
  private handleEvents(
    request: IncomingMessage,
    response: ServerResponse,
    sessionId: string,
    url: URL,
  ): void {
    const headerId = request.headers['last-event-id'];
    const fromQuery = url.searchParams.get('from');
    const rawResume = typeof headerId === 'string' && /^\d+$/.test(headerId) ? headerId : fromQuery;
    const lastSent = rawResume !== null && /^\d+$/.test(rawResume) ? Number(rawResume) : undefined;
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    response.write(`retry: ${String(SSE_RETRY_MS)}\n\n`);
    this.activeSse.add(response);
    let closed = false;
    const send = (event: SessionEvent): void => {
      if (closed) return;
      const id = event.seq;
      if (lastSent !== undefined && (id === undefined || id <= lastSent)) return; // 续传去重
      const idLine = id === undefined ? '' : `id: ${String(id)}\n`;
      response.write(`${idLine}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    // 先订阅（不丢直播），回放期间的在飞事件先进缓冲。
    const buffered: SessionEvent[] = [];
    let replayDone = false;
    const unsubscribe = this.hub.subscribe(sessionId, (event) => {
      if (replayDone) send(event);
      else buffered.push(event);
    });
    const heartbeat = setInterval(() => {
      if (!closed) response.write(': ping\n\n');
    }, HEARTBEAT_MS);
    heartbeat.unref();
    const finish = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      this.activeSse.delete(response);
      response.end();
    };
    request.on('close', finish);
    void (async () => {
      try {
        const events = await this.sessionEvents(sessionId);
        for (const event of events) send(event);
        replayDone = true;
        for (const event of buffered.splice(0)) send(event);
      } catch (error) {
        log.warn('workbench.sse.replay_failed', {
          sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
        finish();
      }
    })();
  }

  private json(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  }
}

/** 读 JSON body（1 MiB 上限——超限 413；坏 JSON 400）。 */
async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > BODY_LIMIT_BYTES) {
      // drain 余下数据再回 413：destroy 会连响应一起带走，客户端只见 socket error。
      request.resume();
      throw new HttpError(413, `请求体超过 ${String(BODY_LIMIT_BYTES)} 字节上限`);
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, 'body 不是合法 JSON');
  }
}
