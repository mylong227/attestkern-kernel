/**
 * 工作台 HTTP 服务器（m6-workbench-bridge 2/3）。
 *
 * 把 `WorkbenchHub` + `StoragePort` + `verifyAuditPack` 摆上线路，UI 侧零内核知识：
 *
 *  - `GET  /health`                       存活探针（免鉴权）；
 *  - `GET  /api/sessions`                 会话注册表（hub 所见）；
 *  - `GET  /api/sessions/:id/events`      **SSE 直播**：历史回放 → 实时推送，
 *         `Last-Event-ID`（= 事件 seq）断线续传；每事件 `id:seq` / `event:<type>` / `data:<json>`；
 *  - `GET  /api/sessions/:id/state`       一次投影快照（`projectSession`，含挂起提问）；
 *  - `POST /api/sessions/:id/answers`     回答挂起提问（body: `{answers: AskAnswer[]}`；无 pending → 409）；
 *  - `POST /api/audit/verify`             审计包离线复核（body: `{pack, trustStore?}` → `AuditPackVerdict`）。
 *
 * 鉴权：复用 `ServerAuthGuard`（Bearer / ?token= / cookie；令牌缺省回落 `OMNI_SERVE_TOKEN`）；
 * 非回环绑定必须配令牌（fail-closed，同 McpHttpServer 口径）。
 *
 * 数据源口径：state/SSE 的回放取 `mergeEvents(storage.load(id), hub.eventsOf(id))`——
 * hub 缓冲是**进程内完整直播流**（SessionRecorder 每次落盘都广播），storage 补进程启动前的
 * 历史；两者按 event.id 去重、storage 在前。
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
}

/** `listen()` 的返回（port 0 时为真实端口）。 */
export interface WorkbenchListenAddress {
  readonly host: string;
  readonly port: number;
  /** 便捷拼装的健康检查 URL。 */
  readonly url: string;
}

const HEARTBEAT_MS = 15_000;

export class WorkbenchServer {
  /** 事件扇出 + 提问桥（注入 `ConfigFactory` 的 `events` 与 `userResponder`）。 */
  public readonly hub: WorkbenchHub;
  private readonly storage: StoragePort;
  private readonly host: string;
  private readonly guard: ServerAuthGuard;
  private readonly http: Server;

  private constructor(options: WorkbenchServerOptions, hub: WorkbenchHub, token: string) {
    this.hub = hub;
    this.storage = options.storage;
    this.host = options.http.host;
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

  /** 关闭（幂等；SSE 连接随服务器一并终止）。 */
  public async close(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.http.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  }

  /** 真实端口（未 listen 时 undefined；port 0 场景由内核分配）。 */
  public port(): number | undefined {
    const address = this.http.address();
    return address === null || typeof address === 'string' ? undefined : address.port;
  }

  // ---- 请求路由 ----

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;
    try {
      if (path === '/health') {
        this.json(response, 200, { ok: true, service: 'omniharness-workbench' });
        return;
      }
      if (!this.guard.verify(request)) {
        this.json(response, 401, { error: '未授权（Bearer / ?token= / cookie）' });
        return;
      }
      if (request.method === 'GET' && path === '/api/sessions') {
        this.json(response, 200, { sessions: this.hub.sessionInfos() });
        return;
      }
      const sessionMatch = /^\/api\/sessions\/([^/]+)(\/(events|state|answers))?$/.exec(path);
      if (sessionMatch !== null) {
        const sessionId = decodeURIComponent(sessionMatch[1] ?? '');
        const sub = sessionMatch[3];
        if (sub === 'events' && request.method === 'GET') {
          this.handleEvents(request, response, sessionId);
          return;
        }
        if ((sub === 'state' || sub === undefined) && request.method === 'GET') {
          const events = await this.sessionEvents(sessionId);
          this.json(response, 200, projectSession(events, this.hub.pendingAsk(sessionId)));
          return;
        }
        if (sub === 'answers' && request.method === 'POST') {
          const body = (await readJson(request)) as { answers?: AskAnswer[] };
          if (!Array.isArray(body.answers)) {
            this.json(response, 400, { error: 'body 必须是 {answers: AskAnswer[]}' });
            return;
          }
          if (!this.hub.answer(sessionId, body.answers)) {
            this.json(response, 409, { error: '该会话没有挂起提问' });
            return;
          }
          this.json(response, 200, { ok: true });
          return;
        }
      }
      if (request.method === 'POST' && path === '/api/audit/verify') {
        const body = (await readJson(request)) as { pack?: AuditPack; trustStore?: Record<string, string> };
        if (body.pack === undefined) {
          this.json(response, 400, { error: 'body 必须是 {pack, trustStore?}' });
          return;
        }
        const verdict: AuditPackVerdict = verifyAuditPack(body.pack, body.trustStore);
        this.json(response, 200, verdict);
        return;
      }
      this.json(response, 404, { error: `未知端点 ${path}` });
    } catch (error) {
      log.warn('workbench.request.failed', {
        path,
        error: error instanceof Error ? error.message : String(error),
      });
      this.json(response, 500, { error: error instanceof Error ? error.message : String(error) });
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
   * 续传：`Last-Event-ID`（seq）——只发 seq 更大的事件。
   */
  private handleEvents(request: IncomingMessage, response: ServerResponse, sessionId: string): void {
    const lastEventIdHeader = request.headers['last-event-id'];
    const lastSent =
      typeof lastEventIdHeader === 'string' && /^\d+$/.test(lastEventIdHeader)
        ? Number(lastEventIdHeader)
        : undefined;
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });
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

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text === '' ? {} : (JSON.parse(text) as unknown);
}
