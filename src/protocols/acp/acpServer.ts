import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import type { ApprovalDecision } from '../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { API_VERSION } from '../../contracts/version.ts';
import type { RpcMessage } from '../../foundation/jsonRpc.ts';
import { Canonical } from '../../foundation/canonical.ts';
import { jsonRpc } from '../../foundation/jsonRpc.ts';
import { PendingRequests } from '../../foundation/concurrency/pendingRequests.ts';
import { createHash } from 'node:crypto';
import { AcpAuthentication } from './acpAuthentication.ts';
import { AcpEventMapper } from './acpEventMapper.ts';
import type {
AcpAgentCapabilities,
AcpContentBlock,
AcpElicitationResponse,
AcpPermissionOption,
AcpPermissionOutcome,
AcpPermissionRequest,
AcpPermissionResponse,
AcpPromptResponse,
AcpSessionUpdate
} from './acpProtocol.ts';
import {
ACP_ERROR_INTERNAL,
ACP_ERROR_INVALID_PARAMS,
ACP_ERROR_INVALID_REQUEST,
ACP_ERROR_METHOD_NOT_FOUND,
ACP_METHOD_AUTHENTICATE,
ACP_METHOD_ELICITATION_CREATE,
ACP_METHOD_INITIALIZE,
ACP_METHOD_LOGOUT,
ACP_METHOD_REQUEST_PERMISSION,
ACP_METHOD_SESSION_CANCEL,
ACP_METHOD_SESSION_CLOSE,
ACP_METHOD_SESSION_LIST,
ACP_METHOD_SESSION_LOAD,
ACP_METHOD_SESSION_NEW,
ACP_METHOD_SESSION_PROMPT,
ACP_METHOD_SESSION_RESUME,
ACP_METHOD_SESSION_UPDATE,
ACP_PROTOCOL_VERSION,
} from './acpProtocol.ts';
import { AcpQuestionUplink } from './acpQuestionUplink.ts';
import { AcpRequestError } from './acpRequestError.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { AcpServerOptions } from "./acpServer/acpServerOptions.ts";
import { AcpSessionLifecycle } from './acpSessionLifecycle.ts';
import type { AcpSessionState } from './acpSessionRegistry.ts';
import { AcpSessionRegistry } from './acpSessionRegistry.ts';
import { AcpValidation } from './acpValidation.ts';

/** 默认权限请求等待上限（毫秒）：超时按拒绝兑现（fail-closed）。 */
const DEFAULT_PERMISSION_TIMEOUT_MS = 120_000;

/**
 * 自动放行的**只读**工具白名单。
 *
 * 旧实现用「写类黑名单」：MCP/插件/extraTools 的名字不在内置集合里 ⇒ 未登记即放行（fail-open）。
 * 权限面必须反过来——只对明确只读的内置工具免询问，其余（含所有未登记名）一律 ask。
 */
const ACP_READ_ONLY: ReadonlySet<string> = new Set<string>([
  TOOL_NAMES.readFile,
  TOOL_NAMES.listDir,
  TOOL_NAMES.grep,
  TOOL_NAMES.glob,
  TOOL_NAMES.webFetch,
  TOOL_NAMES.viewImage,
  TOOL_NAMES.viewMedia,
  TOOL_NAMES.planRead,
  TOOL_NAMES.todoRead,
  TOOL_NAMES.memorySearch,
  TOOL_NAMES.recall,
  TOOL_NAMES.lspGoToDefinition,
  TOOL_NAMES.lspFindReferences,
  TOOL_NAMES.lspHover,
  TOOL_NAMES.lspStatus,
  TOOL_NAMES.lspDiagnostics,
  TOOL_NAMES.lspDocumentSymbols,
  TOOL_NAMES.lspWorkspaceSymbols,
]);
export type { AcpServerOptions } from "./acpServer/acpServerOptions.ts";

import type { NormalizedAcpServerOptions } from "./acpServer/normalizedAcpServerOptions.ts";

/**
 * ACP v1 Agent 服务端（JSON-RPC over stdio）。
 *
 * 覆盖：initialize（版本/能力/认证方式）、authenticate/logout、
 * session/new|load|list|resume|close|prompt、session/cancel、
 * session/update（文本/思考/工具调用/计划）、session/request_permission（权限请求/响应）、
 * elicitation/create（多选/开放题的表单提问）。
 * 认证与会话生命周期分别见 `AcpAuthentication` / `AcpSessionLifecycle`。
 */
export class AcpServer {
  private static recovery(error: unknown): { reason: string } | undefined {
    if (!(error instanceof AttestError)) return undefined;
    return error.code === ErrorCode.TURN_NOT_SAVED || error.code === ErrorCode.TURN_SUSPENDED ? { reason: error.code } : undefined;
  }
  /**
   * 审批弹窗入参上限（字节）：与审批载荷的 8 KiB 口径一致（`ApprovalRequest.args` 文档）。
   * 超过即降级为「已截断预览」，不让弹窗被超大载荷拖死。
   */
  private static readonly MAX_RAW_INPUT_BYTES = 8 * 1024;

  /** 归一化依赖。 */
  private readonly deps: NormalizedAcpServerOptions;
  /** 认证状态。 */
  private readonly auth: AcpAuthentication;
  /** 活跃会话表与生命周期簿记。 */
  private readonly registry = new AcpSessionRegistry();
  /** 会话生命周期方法集（new/load/list/resume/close）。 */
  private readonly lifecycle: AcpSessionLifecycle;
  /** 在途的 Client 请求（权限请求 id → 结果）。 */
  private readonly pending = new PendingRequests<number, AcpPermissionOutcome>();
  /** 在途的 elicitation 请求（id → 表单动作）。 */
  private readonly elicitations = new PendingRequests<number, AcpElicitationResponse>();
  /** `run()` 的唤醒回调（`finish()` 兑现一次）。 */
  private finishRun: (() => void) | undefined;
  /** `run()` 的等待 Promise（重复 run 复用同一份，避免重复注册 onClose）。 */
  private runPromise: Promise<void> | undefined;
  /** 会话级可变状态（能力/请求 id/关闭位合并，避免字段数膨胀）。 */
  private readonly state: {
    clientCapabilities: Record<string, unknown>;
    nextRequestId: number;
    closed: boolean;
  } = {
    clientCapabilities: {},
    nextRequestId: 1,
    closed: false,
  };

  /**
   * @param options 传输、会话工厂、权限策略与可选认证端口。
   * @param host 宿主能力门面（阶段3步骤3.4-c3-g）：ID 生成经此注入。
   */
  public constructor(options: AcpServerOptions, host: HostFacade) {
    this.deps = {
      transport: options.transport,
      sessionFactory: options.sessionFactory,
      permissionMode: options.permissionMode ?? 'client',
      permissionTimeoutMs: options.permissionTimeoutMs ?? DEFAULT_PERMISSION_TIMEOUT_MS,
      agentInfo: options.agentInfo ?? {
        name: 'attestkern',
        title: 'AttestKernel',
        version: API_VERSION,
      },
    };
    this.auth = new AcpAuthentication(
      options.authenticator,
      options.requireAuth ?? false,
      this.registry,
    );
    this.lifecycle = new AcpSessionLifecycle({
      registry: this.registry,
      auth: this.auth,
      openSession: (sessionId, cwd) => this.openSession(sessionId, cwd),
      sendUpdate: (sessionId, update) => this.sendUpdate(sessionId, update),
      settlePermissions: (permissionIds) => this.settlePermissions(permissionIds),
      nextId: (prefix) => host.ids.next(prefix),
    });
  }

  /**
   * 启动服务并等待传输关闭（stdio EOF / 进程断开）。
   *
   * **不悬挂**（审计 #12）：传输没有 `onClose` 时（内存替身 / 自定义传输）不再让
   * Promise 永远悬着——`close()` 会兑现同一份收尾。run 之后再 close、或 close 之后
   * 再 run 都立即返回（收尾只做一次）。
   * @returns 传输关闭或 `close()` 时 resolve。
   */
  public async run(): Promise<void> {
    this.deps.transport.onMessage((message) => void this.onMessage(message));
    if (this.state.closed) return;
    if (this.runPromise === undefined) {
      this.runPromise = new Promise<void>((resolve) => {
        this.finishRun = resolve;
      });
      this.deps.transport.onClose?.(() => this.finish());
    }
    await this.runPromise;
  }

  /**
   * 关闭服务（主动断开传输并收尾挂起请求与活跃会话）。
   * @returns 无返回值。
   */
  public close(): void {
    this.finish();
    this.deps.transport.close?.();
  }

  /**
   * 收尾一次（关闭位 / 挂起权限请求 / 活跃会话 / 唤醒 run()）；重复调用无副作用。
   * @returns 无返回值。
   */
  private finish(): void {
    const resolve = this.finishRun;
    this.finishRun = undefined;
    this.state.closed = true;
    this.pending.settleAll({ outcome: 'cancelled' });
    this.elicitations.settleAll({ action: 'cancel' });
    this.registry.shutdown((ids) => this.settlePermissions(ids));
    resolve?.();
  }

  /**
   * 处理一条入站 JSON-RPC 消息（请求 → 分发并回包；通知 → 分发不回包；响应 → 兑现挂起）。
   * @param message 入站消息。
   * @returns 处理完成（异步分发）。
   */
  private async onMessage(message: RpcMessage): Promise<void> {
    if (!('method' in message)) {
      this.onClientResponse(message);
      return;
    }
    const id = 'id' in message ? message.id : undefined;
    const params = (message as { readonly params?: unknown }).params;
    try {
      if (message.method === ACP_METHOD_SESSION_CANCEL) {
        this.cancelSession(params);
        // 2026-12-12 CR2 L2：`session/cancel` 是通知，但 JSON-RPC 侧不能从方法名区分方向；
        // 带 id 到达时必须有响应（否则客户端挂到自己的超时），按非法参数拒绝。
        if (id !== undefined) {
          this.send(jsonRpc.errorResponse(id, ACP_ERROR_INVALID_PARAMS, 'session/cancel 是通知，不得携带 id'));
        }
        return;
      }
      const result = await this.dispatch(message.method, params);
      if (id !== undefined) this.send(jsonRpc.response(id, result));
    } catch (error) {
      if (id === undefined) return;
      const code = error instanceof AcpRequestError ? error.code : ACP_ERROR_INTERNAL;
      const text = error instanceof Error ? error.message : String(error);
      this.send(jsonRpc.errorResponse(id, code, text, AcpServer.recovery(error)));
    }
  }

  /**
   * 按 ACP 方法名分发请求。
   * @param method JSON-RPC 方法名。
   * @param params 方法参数。
   * @returns 方法结果（未知方法抛 `method not found`）。
   */
  private async dispatch(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case ACP_METHOD_INITIALIZE:
        return this.initialize(params);
      case ACP_METHOD_AUTHENTICATE:
        return await this.auth.authenticate(params);
      case ACP_METHOD_LOGOUT:
        return this.auth.logout();
      case ACP_METHOD_SESSION_NEW:
        return await this.lifecycle.newSession(params);
      case ACP_METHOD_SESSION_LOAD:
        return await this.lifecycle.loadSession(params);
      case ACP_METHOD_SESSION_LIST:
        return this.lifecycle.listSessions(params);
      case ACP_METHOD_SESSION_RESUME:
        return await this.lifecycle.resumeSession(params);
      case ACP_METHOD_SESSION_CLOSE:
        return this.lifecycle.closeSession(params);
      case ACP_METHOD_SESSION_PROMPT:
        return await this.promptSession(params);
      default:
        throw new AcpRequestError(`未知方法: ${String(method)}`, ACP_ERROR_METHOD_NOT_FOUND);
    }
  }

  /**
   * initialize：协商协议版本并声明能力（会话生命周期 / 认证方式 / prompt / MCP 传输）。
   * @param params 请求参数（protocolVersion 必填）。
   * @returns initialize 响应。
   */
  private initialize(params: unknown): unknown {
    const record = AcpValidation.recordOf(params);
    const version = record['protocolVersion'];
    if (typeof version !== 'number' || !Number.isInteger(version)) {
      throw new AcpRequestError(`initialize 缺少整数 protocolVersion`, ACP_ERROR_INVALID_PARAMS);
    }
    this.state.clientCapabilities = AcpValidation.recordOf(record['clientCapabilities']);
    const capabilities: AcpAgentCapabilities = {
      loadSession: true,
      promptCapabilities: { image: false, audio: false, embeddedContext: true },
      mcpCapabilities: { http: false, sse: false },
      sessionCapabilities: { list: {}, resume: {}, close: {} },
      ...(this.auth.hasMethods() ? { auth: { logout: {} } } : {}),
    };
    return {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: capabilities,
      agentInfo: this.deps.agentInfo,
      authMethods: this.auth.methods(),
    };
  }

  /**
   * session/prompt：跑一轮提示，返回 stopReason（取消 / 截断 / 正常结束）。
   * @param params 请求参数（sessionId / prompt 内容块）。
   * @returns `{ stopReason }`。
   */
  private async promptSession(params: unknown): Promise<AcpPromptResponse> {
    this.auth.require();
    const record = AcpValidation.recordOf(params);
    const sessionId = AcpValidation.requireString(record, 'sessionId');
    const state = this.registry.require(sessionId);
    if (state.busy) {
      throw new AcpRequestError(`会话 ${String(state.id)} 已有回合在跑`, ACP_ERROR_INVALID_REQUEST);
    }
    const prompt = AcpValidation.promptTextOf(record['prompt']);
    const firstLine = prompt.split('\n', 1)[0] ?? '';
    this.registry.setTitle(state, firstLine);
    state.cancelRequested = false;
    state.busy = true;
    try {
      const result = await state.runtime.run(prompt);
      const stopReason = AcpValidation.stopReasonOf(state.cancelRequested, result);
      const stateOfCheck = result.verificationState;
      if (stateOfCheck !== 'failed' && stateOfCheck !== 'unverified') return { stopReason };
      return { stopReason, _meta: { 'attestkern/verificationState': stateOfCheck } };
    } catch (error) {
      if (state.cancelRequested && !AcpServer.recovery(error)) return { stopReason: 'cancelled' };
      throw error;
    } finally {
      state.busy = false;
      this.registry.touch(state);
    }
  }

  /**
   * session/cancel（通知）：标记本轮取消、中止运行时，并把挂起的权限请求按 cancelled 收尾。
   *
   * 对已 close / 未知会话**幂等**（通知没有响应，直接忽略即可）。
   * @param params 请求参数（sessionId）。
   * @returns 无返回值。
   */
  private cancelSession(params: unknown): void {
    // 2026-11-12 审计 P1（M50）：取消是破坏性操作（终止在跑回合 + 兑现挂起审批），
    // 与 close 同一鉴权层；通知无响应，未认证时按忽略处理。
    this.auth.require();
    const record = AcpValidation.recordOf(params);
    const sessionId = typeof record['sessionId'] === 'string' ? record['sessionId'] : '';
    const state = this.registry.get(sessionId);
    if (state === undefined) return;
    state.cancelRequested = true;
    state.runtime.cancel();
    for (const permissionId of this.registry.permissionIdsOf(sessionId)) {
      this.pending.settle(permissionId, { outcome: 'cancelled' });
      this.elicitations.settle(permissionId, { action: 'cancel' });
      this.registry.removePermissionId(sessionId, permissionId);
    }
  }

  /**
   * 创建会话运行时并登记到活跃表。
   * @param sessionId 会话 id。
   * @param cwd 工作目录。
   * @returns 已登记的会话状态。
   */
  private async openSession(sessionId: string, cwd: string): Promise<AcpSessionState> {
    const identity = this.auth.currentIdentity();
    const runtime = await this.deps.sessionFactory({
      sessionId,
      cwd,
      events: this.eventPortFor(sessionId),
      approvals: this.approvalPortFor(sessionId),
      // 提问上行（2026-11-01；2026-11-02 补 elicitation）：
      // 单选经 request_permission；多选/开放题经 elicitation/create（仅 Client 声明 form 时）。
      // 协作类复用本服务端的 pending 表 / 请求 id / 取消追踪（注入见 acpQuestionUplink）。
      userResponder: new AcpQuestionUplink({
        timeoutMs: this.deps.permissionTimeoutMs,
        supportsElicitationForm: AcpValidation.supportsElicitationForm(
          this.state.clientCapabilities,
        ),
        allocateId: () => this.state.nextRequestId++,
        sendRequest: (id, permission) => {
          this.deps.transport.send(
            jsonRpc.request(
              id,
              ACP_METHOD_REQUEST_PERMISSION,
              permission as unknown as Record<string, unknown>,
            ),
          );
        },
        sendElicitation: (id, request) => {
          this.deps.transport.send(
            jsonRpc.request(
              id,
              ACP_METHOD_ELICITATION_CREATE,
              request as unknown as Record<string, unknown>,
            ),
          );
        },
        registerPending: (id, resolve) => {
          // 与审批上行同一款等待语义：刻意不 unref（挂起必须真的等到响应/超时/断连之一）；
          // 超时按 cancelled 兑现（fail-soft，与无人值守占位同语义）。
          const timeout =
            this.deps.permissionTimeoutMs > 0
              ? {
                  ms: this.deps.permissionTimeoutMs,
                  onTimeout: (handlers: { readonly resolve: (v: AcpPermissionOutcome) => void }) =>
                    handlers.resolve({ outcome: 'cancelled' }),
                }
              : undefined;
          this.pending.register(id, { resolve }, timeout);
        },
        registerElicitationPending: (id, resolve) => {
          const timeout =
            this.deps.permissionTimeoutMs > 0
              ? {
                  ms: this.deps.permissionTimeoutMs,
                  onTimeout: (handlers: {
                    readonly resolve: (v: AcpElicitationResponse) => void;
                  }) => handlers.resolve({ action: 'cancel' }),
                }
              : undefined;
          this.elicitations.register(id, { resolve }, timeout);
        },
        trackPermission: (sid, id) => this.registry.addPermissionId(sid, id),
        untrackPermission: (sid, id) => this.registry.removePermissionId(sid, id),
      }).responder(),
      clientCapabilities: this.state.clientCapabilities,
      ...(identity !== undefined ? { identity } : {}),
    });
    const state: AcpSessionState = {
      id: sessionId,
      cwd,
      runtime,
      mapper: new AcpEventMapper(),
      cancelRequested: false,
      busy: false,
      updatedAt: new Date().toISOString(),
      alwaysDecisions: new Map<string, ApprovalDecision>(),
      ...(identity !== undefined ? { identity } : {}),
    };
    this.registry.add(state);
    return state;
  }

  /**
   * 构造会话事件出口：事件经映射器转为 `session/update` 通知。
   * @param sessionId 会话 id。
   * @returns 事件端口。
   */
  private eventPortFor(sessionId: string): EventPort {
    return {
      name: 'acp',
      emit: (event) => {
        const state = this.registry.get(sessionId);
        if (state === undefined) return;
        for (const update of state.mapper.map(event)) this.sendUpdate(sessionId, update);
      },
    };
  }

  /**
   * 推送一条 session/update 通知（关闭后静默丢弃）。
   * @param sessionId 会话 id。
   * @param update 会话更新。
   * @returns 无返回值。
   */
  private sendUpdate(sessionId: string, update: AcpSessionUpdate): void {
    if (this.state.closed) return;
    this.deps.transport.send(jsonRpc.notify(ACP_METHOD_SESSION_UPDATE, { sessionId, update }));
  }

  /**
   * 构造会话审批端口：读类工具直接放行；写类工具按策略向 Client 请求权限。
   * @param sessionId 会话 id。
   * @returns 审批端口。
   */
  private approvalPortFor(sessionId: string): ApprovalPort {
    return {
      name: 'acp',
      // 行为自述（2026-12-12 CR4/p01-1 的守卫消费位）：`permissionMode:'auto'` 时本端口对一切
      // 调用放行，与 AutoApproval 行为等价；不声明这个位会让「放权审批 × 非隔离沙箱」守卫
      // 按端口名（'acp'）判成「不放权」而静默放过。
      ...(this.deps.permissionMode === 'auto' ? { permitsEverything: true } : {}),
      decide: async (request: ApprovalRequest): Promise<ApprovalDecision> => {
        if (this.deps.permissionMode === 'auto') return 'allow';
        if (ACP_READ_ONLY.has(request.toolName)) return 'allow';
        return this.requestPermission(sessionId, request);
      },
    };
  }

  /**
   * 向 Client 发 session/request_permission 并等待选择（超时/取消一律按拒绝）。
   *
   * `allow-always` / `reject-always` 会写入**会话级**记忆；记忆键自 2026-12-12 CR5/p26-2 起
   * 是「工具名 + `sha256(Canonical.stableStringify(args))`」而不是展示用 target：
   *  - target 会被截断到 120 字符（`ToolTargets.approvalTextOf`）⇒ 前 120 字符相同、尾巴不同的
   *    另一次调用会命中已批准项，一次「总是允许」把**未经审阅的载荷**永久放行；
   *  - rollback / run_plan 这类无目标参数的工具，target 退化为工具名 ⇒ 「盲点总是允许」。
   * 对 target 退化为工具名的工具因此**不提供** allow-always（只允许逐次审批）；
   * 弹窗同时携带 `rawInput`（按体积截断），用户能看到将执行的入参，而不是只有工具名 + 目标。
   * @param sessionId 会话 id。
   * @param request 审批请求（工具名 + 目标 + 可选入参）。
   * @returns allow / deny。
   */
  private async requestPermission(
    sessionId: string,
    request: ApprovalRequest,
  ): Promise<ApprovalDecision> {
    const state = this.registry.get(sessionId);
    const memoryKey = AcpServer.alwaysKeyOf(request.toolName, request.args);
    const remembered = state?.alwaysDecisions.get(memoryKey);
    if (remembered !== undefined) return remembered;
    const id = this.state.nextRequestId++;
    const options = AcpServer.permissionOptionsOf(AcpServer.hasDistinctTarget(request));
    const permission: AcpPermissionRequest = {
      sessionId,
      toolCall: {
        toolCallId: `perm-${String(id)}`,
        title: `${request.toolName}: ${request.target}`,
        name: request.toolName,
        kind: 'other',
        status: 'pending',
        ...(request.args !== undefined ? { rawInput: AcpServer.rawInputOf(request.args) } : {}),
      },
      options,
    };
    this.registry.addPermissionId(sessionId, id);
    const offered = options.map((option) => option.optionId);
    const outcome = await new Promise<AcpPermissionOutcome>((resolve) => {
      const timeout =
        this.deps.permissionTimeoutMs > 0
          ? {
              ms: this.deps.permissionTimeoutMs,
              onTimeout: (handlers: { readonly resolve: (v: AcpPermissionOutcome) => void }) =>
                handlers.resolve({ outcome: 'cancelled' }),
            }
          : undefined;
      this.pending.register(id, { resolve }, timeout);
      this.deps.transport.send(
        jsonRpc.request(id, ACP_METHOD_REQUEST_PERMISSION, {
          ...permission,
        } as unknown as Record<string, unknown>),
      );
    });
    this.registry.removePermissionId(sessionId, id);
    // 2026-11-12 审计 P1（M50）：client 回传的 optionId 必须严格命中本次提供的选项集合
    // ——伪造/自定义 id 一律 fail-closed 拒绝（旧实现 startsWith('allow') 即放行，
    // `allowEverything` 直通审批决策）。
    const decision = AcpValidation.decisionOf(outcome, offered);
    // 「总是」只记本次**真的提供过**的选项：伪造 allow-always（本工具不提供该选项）既不生效，
    // 也不得污染会话记忆。
    if (state !== undefined && AcpServer.rememberedAlways(outcome, offered)) {
      state.alwaysDecisions.set(memoryKey, decision);
    }
    return decision;
  }

  /**
   * 「总是允许/总是拒绝」记忆键：工具名 + 入参规范化摘要（target 可截断，不能作记忆键）。
   * @param toolName 工具名。
   * @param args 工具入参（缺省视为空对象）。
   * @returns 会话记忆键。
   */
  private static alwaysKeyOf(
    toolName: string,
    args: Readonly<Record<string, unknown>> | undefined,
  ): string {
    const canonical = Canonical.stableStringify(args ?? {});
    const digest = createHash('sha256').update(canonical, 'utf8').digest('hex');
    return `${toolName}\u0000${digest}`;
  }

  /**
   * 展示目标是否比工具名更有信息量（退化为工具名 ⇒ 不提供 allow-always）。
   * @param request 审批请求。
   * @returns 目标独立于工具名时为 true。
   */
  private static hasDistinctTarget(request: ApprovalRequest): boolean {
    const target = request.target.trim();
    return target !== '' && target !== request.toolName;
  }

  /**
   * 本次弹窗的选项表（`allow-always` 仅在目标可辨识时提供）。
   * @param allowAlways 是否提供 allow-always。
   * @returns 选项列表。
   */
  private static permissionOptionsOf(allowAlways: boolean): readonly AcpPermissionOption[] {
    return [
      { optionId: 'allow-once', name: `允许一次`, kind: 'allow_once' },
      ...(allowAlways
        ? [{ optionId: 'allow-always', name: `总是允许`, kind: 'allow_always' as const }]
        : []),
      { optionId: 'reject-once', name: `拒绝`, kind: 'reject_once' },
      { optionId: 'reject-always', name: `总是拒绝`, kind: 'reject_always' },
    ];
  }

  /**
   * 权限结果是否命中本次**提供过**的 always 选项（决定是否写入会话级记忆）。
   * @param outcome 权限结果。
   * @param offered 本次提供的 optionId 集合。
   * @returns 应写入记忆时为 true。
   */
  private static rememberedAlways(
    outcome: AcpPermissionOutcome,
    offered: readonly string[],
  ): boolean {
    if (!AcpValidation.isAlwaysOption(outcome)) return false;
    return outcome.outcome === 'selected' && offered.includes(outcome.optionId);
  }

  /**
   * 审批弹窗的入参（按体积截断）。
   *
   * 2026-12-12 CR5/p26-2：旧实现完全丢弃 `request.args`，弹窗只有「工具名: 目标」——模型把
   * 破坏性载荷藏在入参里时用户是在盲审。上限沿用审批载荷的 8 KiB 口径
   * （见 `ApprovalRequest.args` 文档）：超过即降级为「已截断预览」字符串（仍是合法 JSON 文本），
   * 既不让弹窗被超大载荷拖死，也不隐藏「有更多内容」这一事实。
   * @param args 工具入参。
   * @returns 原入参；超限时为截断标记 + 预览。
   */
  private static rawInputOf(args: Readonly<Record<string, unknown>>): unknown {
    let text: string;
    try {
      text = JSON.stringify(args) ?? '{}';
    } catch {
      // 循环引用等不可序列化载荷：只报事实，不做深拷贝（绝不因弹窗构造打断审批链）。
      return { truncated: false, unserializable: true };
    }
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes <= AcpServer.MAX_RAW_INPUT_BYTES) return args;
    return {
      truncated: true,
      bytes,
      preview: AcpServer.utf8Within(text, AcpServer.MAX_RAW_INPUT_BYTES),
    };
  }

  /**
   * 按 UTF-8 字节截断文本（不切断多字节序列；尾部的替换符逐个剔除）。
   * @param text 原文本。
   * @param maxBytes 字节上限。
   * @returns 截断后的文本。
   */
  private static utf8Within(text: string, maxBytes: number): string {
    let sliced = Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
    while (sliced.endsWith('\uFFFD')) sliced = sliced.slice(0, -1);
    return sliced;
  }

  /**
   * 处理 Client 的响应消息：按 id 兑现挂起的权限 / elicitation 请求。
   * @param message 入站响应。
   * @returns 无返回值。
   */
  private onClientResponse(message: RpcMessage): void {
    if (!('id' in message) || typeof message.id !== 'number') return;
    const permission = this.pending.take(message.id);
    if (permission !== undefined) {
      if ('error' in message) {
        permission.resolve({ outcome: 'cancelled' });
        return;
      }
      const response = AcpValidation.recordOf((message as { readonly result?: unknown }).result);
      const outcome = AcpValidation.recordOf(response['outcome']);
      const optionId = outcome['optionId'];
      permission.resolve(
        outcome['outcome'] === 'selected' && typeof optionId === 'string'
          ? { outcome: 'selected', optionId }
          : { outcome: 'cancelled' },
      );
      return;
    }
    const elicitation = this.elicitations.take(message.id);
    if (elicitation === undefined) return;
    if ('error' in message) {
      elicitation.resolve({ action: 'cancel' });
      return;
    }
    const result = AcpValidation.recordOf((message as { readonly result?: unknown }).result);
    const action = result['action'];
    if (action === 'accept' || action === 'decline' || action === 'cancel') {
      elicitation.resolve({ action, content: AcpValidation.recordOf(result['content']) });
      return;
    }
    elicitation.resolve({ action: 'cancel' });
  }

  /**
   * 发送一条 JSON-RPC 消息（关闭后静默丢弃）。
   * @param message 待发送消息。
   * @returns 无返回值。
   */
  private send(message: RpcMessage): void {
    if (this.state.closed) return;
    this.deps.transport.send(message);
  }

  /**
   * 把一组挂起权限请求按 cancelled 收尾（close / 传输关闭时调用）。
   * @param permissionIds 权限请求 id 列表。
   * @returns 无返回值。
   */
  private settlePermissions(permissionIds: readonly number[]): void {
    for (const id of permissionIds) {
      this.pending.settle(id, { outcome: 'cancelled' });
      this.elicitations.settle(id, { action: 'cancel' });
    }
  }
}

/** 内容块类型（供测试/调用方构造 prompt 时复用）。 */
export type { AcpContentBlock,AcpPermissionResponse };
