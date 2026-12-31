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
 * 浏览器 SSE 用 `?token=`**；令牌缺省回落 `ATTESTKERN_SERVE_TOKEN`）；非回环绑定必须配令牌。
 * CORS：默认回环 origin 回显（同 MCP 服务端口径，`corsOrigin: 'loopback'`），可显式配
 * 精确 origin 或 `'*'`；OPTIONS 预检免鉴权（浏览器预检不带凭据），实际请求仍全量鉴权。
 * 加固：`close()` 先优雅结束全部活跃 SSE 再关 socket（node:http 的 close 会等连接，
 * 不结束 SSE 服务器永远关不掉）；请求体 1 MiB 上限（413）；坏 JSON 400（不落 500）。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { StoragePort } from '../../contracts/ports/memory/storage/storagePort.ts';
import type { AuditPack, AuditPackVerdict } from '../../contracts/ports/receipts/auditPack.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { SessionView } from '../../contracts/ports/runtime/agent/sessionView.ts';
import type { AskAnswer } from '../../contracts/ports/runtime/userResponder/askAnswer.ts';
import type { WorkbenchHost } from '../../contracts/ports/host/workbenchHost.ts';
import { WorkbenchHostFactory } from '../composition/workbenchHostFactory.ts';
import type { WorkbenchTokenSource } from './workbenchServer/workbenchTokenSource.ts';
import type { HostAuthGuard } from '../../contracts/ports/host/hostAuthGuard.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { Jcs } from '../../foundation/jcs.ts';
import { SessionProjector } from './projectSession/sessionProjector.ts';
import type { ProjectSessionLabels } from './projectSession/projectSessionLabels.ts';
import { WorkbenchHub } from './workbenchHub.ts';
import type { WorkbenchServerOptions } from "./workbenchServer/workbenchServerOptions.ts";
import type { WorkbenchSessionAuthorizer } from './workbenchSessionAuthorizer.ts';
export type { WorkbenchListenAddress } from "./workbenchServer/workbenchListenAddress.ts";
export type { WorkbenchServerOptions } from "./workbenchServer/workbenchServerOptions.ts";
export type { WorkbenchTokenSource } from "./workbenchServer/workbenchTokenSource.ts";

import { HttpError } from "./workbenchServer/httpError.ts";
import type { WorkbenchListenAddress } from "./workbenchServer/workbenchListenAddress.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

const HEARTBEAT_MS = 15_000;
const BODY_LIMIT_BYTES = 1_048_576;
/**
 * 单个 SSE 客户端的待发缓冲上限（8 MiB）。慢/挂起客户端（浏览器标签页休眠、网络停顿）
 * 不设上限时，`response.write()` 把整条事件流堆在进程内存里——一个卡住的订阅者就能
 * 让宿主 OOM（2026-11-06 压测：50 个已中断但未退订的客户端 + 20k 事件 ⇒ RSS +1.47 GB）。
 * 超限即断开该客户端：EventSource 会自动重连并带 Last-Event-ID 续传，数据不丢。
 */
const SSE_MAX_BACKLOG_BYTES = 8 * 1024 * 1024;
/** SSE 回放期间的在飞事件缓冲上限（条）；超限断流让客户端带 `?from=` 重连。 */
const SSE_REPLAY_BUFFER_LIMIT = 10_000;
const CORS_LOOPBACK_ECHO = 'loopback';
const SSE_RETRY_MS = 3_000;

export class WorkbenchServer {
  /** 事件扇出 + 提问桥（注入 `ConfigFactory` 的 `events` 与 `userResponder`）。 */
  public readonly hub: WorkbenchHub;
  private readonly storage: StoragePort;
  private readonly sessionView: WorkbenchServerOptions['sessionView'];
  private readonly host: string;
  /** 调用方声明的监听端口（0 = 内核分配；2026-11-06 修复：旧实现硬编码 0，配置端口被忽略）。 */
  private readonly requestedPort: number;
  private readonly corsOrigin: string;
  private readonly discoverSessions: (() => Promise<readonly string[]>) | undefined;
  private readonly guard: HostAuthGuard;
  private readonly authorizeSession: WorkbenchSessionAuthorizer | undefined;
  private readonly http: Server;
  /** `close()` 的幂等缓存（与 McpHttpServer 同口径：重复/并发 close 共用同一个 promise）。 */
  private closePromise: Promise<void> | undefined;
  /** 活跃 SSE 的清理函数，关闭服务器时统一解除订阅并结束响应。 */
  private readonly activeSse = new Set<() => void>();

  private constructor(
    options: WorkbenchServerOptions & { readonly hub: WorkbenchHub },
    private readonly services: WorkbenchHost,
    token: string,
  ) {
    this.hub = options.hub;
    this.storage = options.storage;
    this.sessionView = options.sessionView;
    this.host = options.http.host;
    this.requestedPort = options.http.port;
    this.corsOrigin = options.corsOrigin ?? CORS_LOOPBACK_ECHO;
    this.discoverSessions = options.discoverSessions;
    this.authorizeSession = options.authorizeSession;
    // 显式 corsOrigin 必须同时进入 Origin 防线（MCP-3 同型缺陷）：否则 CORS 头放行了、
    // ServerAuthGuard 仍按「非回环 Origin」401，选项等于装饰品。
    this.guard = services.auth.create(
      token,
      this.corsOrigin === CORS_LOOPBACK_ECHO ? [] : [this.corsOrigin],
      // DNS rebinding 防线：Host 白名单跟随实际绑定地址（通配绑定交给 `'*'`）。
      services.auth.bindHostAllowList(this.host),
    );
    this.http = createServer((request, response) => {
      response.on('error', () => {
        // 客户端提前断开时写响应会触发 'error'（httpServer.ts 同一课）：无监听会被 Node 22
        // 升级为 uncaughtException；写失败伴随连接死亡，无需上报。
      });
      void this.handle(request, response);
    });
    // R4/p08-2：`listen()` 的 `once('error', reject)` 在成功后必须摘除，否则**首个运行期**
    // server error（accept 期 EMFILE/ENFILE 等）会被那个已 settled 的 reject 吞掉：不落日志、
    // 不置状态，服务静默不再接受连接而 `/health` 探针仍绿。这里注册常驻监听器把运行期错误
    // 转成可观测告警（listen 期的错误仍由 `listen()` 自己的 once 监听器负责拒启动）。
    this.http.on('error', (error: unknown) => {
      if (!this.http.listening) return;
      this.services.log.warn('workbench.server.error', { error: ErrorMessage.of(error) });
    });
  }

  /**
   * 构造服务器（未 listen；生命周期由调用方控制）。
   * @param options 选项。
   * @returns 服务器实例（`.hub` 供内核配置注入 `events` 与 `userResponder`）。
   */
  public static create(options: WorkbenchServerOptions): WorkbenchServer {
    const host = new WorkbenchHostFactory().create();
    const { token } = WorkbenchServer.resolveToken(options.http.token, host);
    const hub = options.hub ?? new WorkbenchHub({ historyToken: options.storage.historyToken?.bind(options.storage) });
    return new WorkbenchServer({ ...options, hub }, host, token);
  }

  /**
   * 生效令牌与来源（**唯一**回落点）。
   *
   * 显式 option 优先；只有它 `undefined` 时才回落 `ATTESTKERN_SERVE_TOKEN`（显式空串 =
   * 调用方明确要求无令牌，不回落 env）。装配器的安全告警、句柄 `token` 与
   * `capabilities().securityPosture.workbenchToken` 都读这一处，不再各自实现一遍回落。
   * @param explicit 显式配置的令牌（`undefined` = 未配置）。
   * @returns 生效令牌（空串 = 未启用鉴权）与来源三档。
   */
  public static effectiveTokenOf(explicit?: string | undefined): {
    readonly token: string;
    readonly source: WorkbenchTokenSource;
  } {
    return WorkbenchServer.resolveToken(explicit, new WorkbenchHostFactory().create());
  }

  private static resolveToken(explicit: string | undefined, host: WorkbenchHost): { token: string; source: WorkbenchTokenSource } {
    if (explicit !== undefined) {
      const trimmed = explicit.trim();
      return trimmed === '' ? { token: '', source: 'none' } : { token: trimmed, source: 'option' };
    }
    const fromEnv = (host.env.current()[host.auth.tokenEnv] ?? '').trim();
    return fromEnv === ''
      ? { token: '', source: 'none' }
      : { token: fromEnv, source: 'env' };
  }

  /**
   * 启动 HTTP 监听（端口 0 由内核分配）。
   * @returns 实际监听地址（IPv6 绑定时 `host`/`url` 带方括号，可直接拼 URL）。
   * @throws Error 非回环绑定且未配令牌时拒绝启动（fail-closed）；端口占用/权限问题时抛可行动消息。
   */
  public async listen(): Promise<WorkbenchListenAddress> {
    this.services.auth.assertBindSafe(this.host, this.guard.enabled ? 'configured' : undefined);
    if (!this.services.auth.isLoopback(this.host) && this.authorizeSession === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, '非回环工作台需要配置 authorizeSession');
    }
    if (this.http.listening) return this.listenAddressOf(this.http, this.host);
    // 端口 0：先取一个 Fetch 可连接的临时端口（避免落到 6000 等坏端口，浏览器 SSE 连不上）。
    const port = this.requestedPort === 0 ? await this.services.ports.acquire(this.host) : this.requestedPort;
    return new Promise<WorkbenchListenAddress>((resolve, reject) => {
      // R4/p08-2：与 `McpHttpServer.listen` 同口径——**两个**监听器都在 settled 后摘除，
      // 运行期 error 交给构造器里注册的常驻告警监听器。
      const cleanup = (): void => {
        this.http.off('error', onError);
        this.http.off('listening', onListening);
      };
      const onError = (error: unknown): void => {
        cleanup();
        reject(
          new AttestError(
            ErrorCode.NOT_READY,
            `工作台服务器监听 ${this.host}:${String(port)} 失败：${ErrorMessage.of(error)}`,
          ),
        );
      };
      const onListening = (): void => {
        cleanup();
        try {
          resolve(this.listenAddressOf(this.http, this.host));
        } catch (error) {
          reject(error);
        }
      };
      this.http.once('error', onError);
      this.http.once('listening', onListening);
      try {
        this.http.listen(port, this.host);
      } catch (error) {
        cleanup();
        onError(error);
      }
    });
  }

  /**
   * 监听地址归一（`host` 回填**配置**的绑定主机，而不是 Node 解析后的裸地址）。
   *
   * 两处理由（R4/p08-2）：
   *  1. `address.address` 在 IPv6 下是裸 `::1`，`http://::1:<port>` 不是合法 URL
   *     （`new URL()` 抛 ERR_INVALID_URL），宿主按 `${host}:${port}` 拼也不可用；
   *  2. `host: 'localhost'` 时 `address.address` 会变成 `127.0.0.1`，与调用方声明不一致
   *     （与 `McpHttp.listenAddressOf` 同口径：返回配置值）。
   * 展示层加方括号（{@link WorkbenchHost.bracketedHost}），比较层仍用裸主机名。
   * @param server 已监听的 HTTP 服务器。
   * @param host 配置的绑定主机。
   * @returns 监听地址。
   * @throws AttestError 底层地址为空（未监听 / 管道地址）时——绝不返回假端口。
   */
  private listenAddressOf(server: Server, host: string): WorkbenchListenAddress {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new AttestError(
        ErrorCode.NOT_READY,
        '工作台服务器监听地址异常（address 为空或为 pipe 路径）',
      );
    }
    const displayHost = this.services.bracketedHost(host);
    return {
      host: displayHost,
      port: address.port,
      url: `http://${displayHost}:${String(address.port)}/health`,
    };
  }

  /**
   * 关闭（幂等）。**先优雅结束全部活跃 SSE**——node:http 的 close 会等既有连接结束，
   * 长连接不 end 服务器就永远关不掉（真实 UI 常驻 SSE，这是上线必修项）。
   */
  public async close(): Promise<void> {
    // 幂等：重复/并发 close 共用同一个 promise；未监听时是 no-op（不是 ERR_SERVER_NOT_RUNNING 拒绝）。
    if (this.closePromise !== undefined) return this.closePromise;
    if (!this.http.listening) return Promise.resolve();
    this.closePromise = new Promise((resolve, reject) => {
      for (const finish of this.activeSse) finish();
      // 平台防御：http.close 只在 server 未监听时回 ERR_SERVER_NOT_RUNNING，而上方已判 listening。
      /* v8 ignore next */
      this.http.close((error) => (error === undefined ? resolve() : reject(error)));
    });
    return this.closePromise;
  }

  /** 真实端口（未 listen 时 undefined；port 0 场景由内核分配）。 */
  public port(): number | undefined {
    const address = this.http.address();
    return address === null || typeof address === 'string' ? undefined : address.port;
  }

  // ---- CORS ----

  /** 本请求的 origin 是否在允许集（'loopback' 模式回显回环 origin）。 */
  private originAllowed(origin: string | undefined): boolean {
    // 结构不可达：originAllowed 的唯一调用点已判 typeof origin === 'string' ⇒ 入参恒为字符串。
    /* v8 ignore next 2 */
    if (origin === undefined) return false;
    if (this.corsOrigin === '*') return true;
    if (this.corsOrigin === CORS_LOOPBACK_ECHO) {
      try {
        return this.services.auth.isLoopback(new URL(origin).hostname);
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
    // URL 解析必须在 try 内：绝对形式请求目标（代理合法形态）如 `http://[` 会让 `new URL`
    // 抛 ERR_INVALID_URL；旧实现放在 try 外 + `void this.handle()` ⇒ 未处理拒绝，Node 22 直接退出。
    let url: URL;
    try {
      // 结构不可达：Node 的 IncomingMessage.url 在 HTTP/1.1 请求下恒为 string。
      /* v8 ignore next */
      url = new URL(request.url ?? '/', 'http://localhost');
    } catch {
      this.json(response, 400, { error: `非法请求 URL` });
      return;
    }
    const path = url.pathname;
    try {
      this.applyCors(request, response);
      if (request.method === 'OPTIONS') {
        this.preflight(request, response);
        return;
      }
      if (path === '/health') {
        this.json(response, 200, { ok: true, service: 'attestkern-workbench' });
        return;
      }
      if (!this.guard.verify({ url: request.url, headers: request.headers }, this.services.auth.isLoopback(this.host))) {
        this.json(response, 401, { error: '未授权' });
        return;
      }
      if (request.method === 'GET' && path === '/api/sessions') {
        const visible = [];
        for (const session of await this.sessionList()) {
          if (await this.sessionAllowed(request, session.sessionId, 'read')) visible.push(session);
        }
        this.json(response, 200, { sessions: visible });
        return;
      }
      const sessionMatch = /^\/api\/sessions\/([^/]+)(\/(events|state|answers))?$/.exec(path);
      if (sessionMatch !== null) {
        let sessionId: string;
        try {
          // 结构不可达：正则捕获组在 match !== null 时必有值。
          /* v8 ignore next */
          sessionId = decodeURIComponent(sessionMatch[1] ?? '');
        } catch {
          throw new HttpError(400, `会话 id 不是合法的 URL 编码`);
        }
        const sub = sessionMatch[3];
        const operation = sub === 'answers' && request.method === 'POST' ? 'answer' : 'read';
        if (!(await this.sessionAllowed(request, sessionId, operation))) {
          throw new HttpError(403, '会话访问未授权');
        }
        if ((sub === undefined || sub === 'state') && request.method === 'GET') {
          const view = await this.readView(sessionId);
          this.json(response, 200, {
            ...SessionProjector.project(view.events, view.recovery === 'deferred' ? undefined : this.hub.pendingAsk(sessionId),
              WorkbenchServer.projectionLabels()),
            sessionId, active: view.active, pending: view.pending, head: view.head, recovery: view.recovery, incomplete: view.recovery === 'deferred',
          });
          return;
        }
        if (sub === 'events' && request.method === 'GET') {
          this.handleEvents(request, response, sessionId, url);
          return;
        }
        if (sub === 'answers' && request.method === 'POST') {
          const body = await WorkbenchServer.readJson(request);
          if (!Shape.isObject(body) || !Array.isArray(body['answers'])) {
            throw new HttpError(400, `body 必须是 {answers: AskAnswer[]}`);
          }
          const answers = body['answers'];
          if (!answers.every((answer) => WorkbenchServer.isAskAnswer(answer))) {
            throw new HttpError(400, `answers 的每一项必须是 {id, selected[], custom?}`);
          }
          const pending = this.hub.pendingAsk(sessionId);
          if (pending === undefined) {
            this.json(response, 409, { error: `该会话没有挂起提问` });
            return;
          }
          // 回答必须**恰好**覆盖当前挂起问题：错位/过期/重复一律 409（文档承诺，且防把旧答案喂给模型）。
          const expected = new Set(pending.questions.map((question) => question.id));
          const given = answers.map((answer) => answer.id);
          const exact =
            given.length === expected.size &&
            new Set(given).size === given.length &&
            given.every((id) => expected.has(id));
          if (!exact) {
            throw new HttpError(409, `回答与当前挂起提问不匹配（错位 / 过期 / 重复）`);
          }
          // 结构不可达：上方 pendingAsk 与此处 answer 之间无 await，同会话 pending 不可能在此消失。
          if (!this.hub.answer(sessionId, answers)) {
            this.json(response, 409, { error: `该会话没有挂起提问` });
            return;
          }
          this.json(response, 200, { ok: true });
          return;
        }
        // 路径命中但方法不对：405（而不是误导性的 404）。
        throw new HttpError(405, `${String(request.method)} 不适用于 ${String(path)}`);
      }
      if (request.method === 'POST' && path === '/api/audit/verify') {
        const body = await WorkbenchServer.readJson(request);
        if (!Shape.isObject(body) || !WorkbenchServer.isAuditPack(body['pack'])) {
          throw new HttpError(400, `body 必须是 {pack, trustStore?}（pack.receipts 必须是数组）`);
        }
        const verdict: AuditPackVerdict = this.services.verifyAudit(
          body['pack'],
          Shape.isObject(body['trustStore']) ? (body['trustStore'] as Record<string, string>) : undefined,
        );
        this.json(response, 200, verdict);
        return;
      }
      this.json(response, 404, { error: `未知端点 ${String(path)}` });
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      const message = ErrorMessage.of(error);
      if (status >= 500) {
        this.services.log.warn('workbench.request.failed', { path, error: message });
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
      this.services.log.warn('workbench.discover.failed', {
        error: ErrorMessage.of(error),
      });
      return live;
    }
  }

  /** 独立工作台按事件身份合并，嵌入宿主直接使用 Agent 的权威截面。 */
  private async readView(sessionId: string): Promise<SessionView> {
    if (this.sessionView) {
      const view = await this.sessionView(sessionId);
      if (view.sessionId !== sessionId || view.events.some(event => event.sessionId !== sessionId)) {
        throw new HttpError(409, '会话归属不符');
      }
      return view;
    }
    const token = this.storage.historyToken?.(sessionId);
    let history: readonly SessionEvent[];
    try {
      history = await this.storage.load(sessionId);
    } catch (error) {
      this.services.log.warn('workbench.storage.load_failed', { sessionId, error: ErrorMessage.of(error) });
      return new SessionView(sessionId, [], { recovery: 'deferred' });
    }
    // 只补可证明与本次读取同一存档的增量。普通缓存无法证明旧尾部仍然有效。
    if (token !== this.storage.historyToken?.(sessionId)) throw new HttpError(409, '读取期间存档已变化，请重新连接');
    const cached = this.hub.eventsOf(sessionId, token);
    const live = token === undefined ? [] : cached;
    const seen = new Map<string, SessionEvent>();
    for (const event of [...history, ...live]) {
      if (!event.id || event.sessionId !== sessionId) throw new HttpError(409, '会话归属不符');
      const existing = seen.get(event.id);
      if (existing && Jcs.serialize(SessionView.visible(existing)) !== Jcs.serialize(SessionView.visible(event))) {
        throw new HttpError(409, '同一事件标识的内容不一致');
      }
      seen.set(event.id, event);
    }
    const events = SessionProjector.mergeEvents([...new Map(history.map(event => [event.id, event])).values()], live);
    return new SessionView(sessionId, events);
  }

  private async sessionAllowed(
    request: IncomingMessage, sessionId: string, operation: 'read' | 'answer',
  ): Promise<boolean> {
    const authorize = this.authorizeSession;
    return authorize === undefined || (await authorize(request, sessionId, operation)) === true;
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
    const raw = typeof headerId === 'string' ? headerId : url.searchParams.get('from');
    const cursor = raw !== null && /^\d+$/u.test(raw) ? Number(raw) : undefined;
    // 独立工作台的直播、待答通知和首帧必须属于同一份存档。嵌入式宿主使用自己的活动视图。
    const currentToken = (): symbol | undefined => this.sessionView ? undefined : this.storage.historyToken?.(sessionId);
    const initialToken = currentToken();
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    response.write(`retry: ${String(SSE_RETRY_MS)}\n\n`);
    let closed = false;
    let replayDone = false;
    let last: SessionView['head'];
    const buffered: SessionEvent[] = [];
    const finish = (): void => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      stopReset();
      stopAsk();
      buffered.length = 0;
      this.activeSse.delete(finish);
      if (!response.writableEnded && !response.destroyed) response.end();
    };
    const resync = (reason: string): void => {
      if (closed) return;
      try {
        if (!response.writableEnded && !response.destroyed) {
          const retryable = reason !== 'snapshot-too-large';
          response.write(`event: resync\ndata: ${JSON.stringify({ sessionId, reason, retryable })}\n\n`);
        }
      } finally { finish(); }
    };
    const write = (frame: string): void => {
      if (closed) return;
      if (response.destroyed || response.writableEnded) return finish();
      if (response.writableLength + Buffer.byteLength(frame) > SSE_MAX_BACKLOG_BYTES) return resync('backpressure');
      try {
        if (currentToken() !== initialToken) return resync('history-changed');
        response.write(frame);
      } catch (error) {
        finish();
        this.services.log.warn('workbench.sse.write_failed', { sessionId, error: ErrorMessage.of(error) });
      }
    };
    const send = (event: SessionEvent): void => {
      const id = event.seq === undefined ? '' : `id: ${String(event.seq)}\n`;
      write(`${id}event: ${event.type}\ndata: ${JSON.stringify(SessionView.visible(event))}\n\n`);
    };
    const live = (event: SessionEvent): void => {
      if (closed) return;
      if (last?.eventId === event.id) {
        if (currentToken() !== initialToken) resync('history-changed');
        return;
      }
      if (event.type === 'rollback') return resync('rollback');
      // ask_user 在事件流外直接发出临时提问通知，不占用持久序号。
      if (event.type === 'question' && event.seq === undefined && event.id) return send(event);
      if (event.seq === undefined || !event.id ||
          (last ? event.seq !== last.seq + 1 : event.seq !== 0 && event.seq !== 1)) return resync('sequence');
      last = { seq: event.seq, eventId: event.id };
      send(event);
    };
    // 先订阅再读，回卷与缓存溢出都会废弃读取中的截面。
    const unsubscribe = this.hub.subscribe(sessionId, event => {
      if (replayDone) return live(event);
      if (event.type === 'rollback') return resync('rollback');
      if (buffered.length >= SSE_REPLAY_BUFFER_LIMIT) return resync('overflow');
      buffered.push(event);
    });
    const stopReset = this.hub.subscribeReset(sessionId, () => resync('history-changed'));
    const sendAsk = (pendingAsk = this.hub.pendingAsk(sessionId) ?? null): void => {
      write(`event: question\ndata: ${JSON.stringify({ sessionId, pendingAsk })}\n\n`);
    };
    const stopAsk = this.hub.subscribeAsk(sessionId, () => { if (replayDone) sendAsk(); });
    const heartbeat = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
    heartbeat.unref();
    this.activeSse.add(finish);
    response.once('close', finish);
    response.once('error', finish);
    void (async () => {
      try {
        const view = await this.readView(sessionId);
        if (closed) return;
        if (view.sessionId !== sessionId || view.recovery === 'deferred') return resync('recovery');
        const seen = new Set<string>();
        let previous: number | undefined;
        let ordered = true;
        for (const event of view.events) {
          if (!event.id || seen.has(event.id) || event.sessionId !== sessionId) return resync('identity');
          if (event.seq === undefined) ordered = false;
          else if (previous !== undefined && event.seq !== previous + 1) return resync('sequence');
          previous = event.seq;
          seen.add(event.id);
        }
        // 旧客户端初连只逐条回放。数字游标不能证明前缀，重连时先提供完整替换帧。
        const snapshotOnly = url.searchParams.get('view') === 'snapshot';
        const withSnapshot = snapshotOnly || raw !== null;
        if (withSnapshot) {
          const body = { ...view, pendingAsk: this.hub.pendingAsk(sessionId), replace: true };
          const snapshot = `event: snapshot\ndata: ${JSON.stringify(body)}\n\n`;
          if (response.writableLength + Buffer.byteLength(snapshot) > SSE_MAX_BACKLOG_BYTES) return resync('snapshot-too-large');
          write(snapshot);
          if (closed) return;
        }
        if (!snapshotOnly) {
          let previousCursor = ordered ? cursor : undefined;
          for (const event of view.events) {
            if (closed) return;
            if (event.type === 'rollback') previousCursor = undefined;
            if (previousCursor === undefined || event.seq === undefined || event.seq > previousCursor) send(event);
          }
        }
        last = view.head;
        replayDone = true;
        for (const event of buffered.splice(0)) {
          if (closed) return;
          if (!seen.has(event.id)) live(event);
        }
        const pending = withSnapshot || closed ? undefined : this.hub.pendingAsk(sessionId);
        if (pending) sendAsk(pending);
      } catch (error) {
        this.services.log.warn('workbench.sse.replay_failed', { sessionId, error: ErrorMessage.of(error) });
        resync('read-failed');
      }
    })();
  }

  private json(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  }

  /** 投影层 UI 标签（服务端内联；浏览器 bundle 不内置文案）。 */
  private static projectionLabels(): ProjectSessionLabels {
    return {
      unknownTool: `(未知工具)`,
      modelQuestion: `[模型提问] 详见挂起提问或后续工具结果`,
      rollbackDefault: `会话已回滚`,
      rollbackFailed: `回滚失败`,
      rollbackSucceeded: `回滚成功`,
    };
  }

  /** 读 JSON body（1 MiB 上限——超限 413；坏 JSON 400）。 */
  private static async readJson(request: IncomingMessage): Promise<unknown> {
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
      throw new HttpError(400, `body 不是合法 JSON`);
    }
  }

  /** 形状校验：与 `AskAnswer` 契约一致（id 非空、selected 为字符串数组、custom 可选字符串）。 */

  /** 形状校验：与 `AskAnswer` 契约一致（id 非空、selected 为字符串数组、custom 可选字符串）。 */
  private static readonly askAnswerShape = Shape.objectOf({
    id: Shape.matching(/^.+$/u),
    selected: Shape.arrayOf(Shape.isString),
    custom: Shape.optional(Shape.isString),
  });

  /** 形状校验：审计包至少要有一个 receipts 数组（否则复核器无法给出有意义的结论）。 */
  private static readonly auditPackShape = Shape.objectOf({ receipts: Shape.isArray });

  private static isAskAnswer(value: unknown): value is AskAnswer {
    return WorkbenchServer.askAnswerShape(value);
  }

  private static isAuditPack(value: unknown): value is AuditPack {
    return WorkbenchServer.auditPackShape(value);
  }
}
