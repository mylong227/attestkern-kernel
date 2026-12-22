import type { RuntimeStartupPolicy } from '../../contracts/ports/runtime/runtimeStartupPolicy.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import type { HostLogger } from '../../contracts/ports/host/hostLogger.ts';
import type { HostIds } from '../../contracts/ports/host/hostIds.ts';
import type { HostEnv } from '../../contracts/ports/host/hostEnv.ts';
import type { HostLimits } from '../../contracts/ports/host/hostLimits.ts';
import type { HostHome } from '../../contracts/ports/host/hostHome.ts';
import type { HostPorts } from '../../contracts/ports/host/hostPorts.ts';
import type { HostProcesses } from '../../contracts/ports/host/hostProcesses.ts';
import type { HostAuth } from '../../contracts/ports/host/hostAuth.ts';
import type { HostAuthGuard } from '../../contracts/ports/host/hostAuthGuard.ts';
import type { HostPendingRequests } from '../../contracts/ports/host/hostPendingRequests.ts';
import type { HostResumeGate } from '../../contracts/ports/host/hostResumeGate.ts';
import type { HostTransports } from '../../contracts/ports/host/hostTransports.ts';
import type { RuntimeLimitsConfig } from '../../contracts/ports/config/runtimeLimits/runtimeLimitsConfig.ts';
import type { EnvName } from '../../contracts/ports/config/envName.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import type { PendingRequest } from '../../contracts/ports/runtime/agent/pendingRequest.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { IncomingMessage } from 'node:http';
import type { HostAuthRequest } from '../../contracts/ports/host/hostAuthRequest.ts';
import { log, Logger } from '../util/logger.ts';
import { Id } from '../util/id.ts';
import { KernelEnv } from '../config/kernelEnv.ts';
import { runtimeLimits } from '../util/runtimeLimits.ts';
import { AttestHome } from '../util/attestHome.ts';
import { SafePort } from '../util/safePort.ts';
import { ProcessTreeKiller } from '../adapters/tool/shell/processTreeKiller.ts';
import { ServerAuthGuard } from '../security/serverAuthGuard.ts';
import { PendingRequestFactory } from '../core/pendingRequestFactory.ts';
import { AgentResumeGate } from '../core/agent/agentResumeGate.ts';
import { LineTransport } from '../transport/lineTransport.ts';

/** 日志能力：委托 kernel 日志基座单例。 */
const logger: HostLogger = {
  debug: (msg, fields) => log.debug(msg, fields),
  info: (msg, fields) => log.info(msg, fields),
  warn: (msg, fields) => log.warn(msg, fields),
  error: (msg, fields) => log.error(msg, fields),
  currentTrace: () => Logger.currentTrace(),
  nextTraceId: (provided) => Logger.nextTraceId(provided),
  withTrace: (traceId, fn) => log.withTrace(traceId, fn),
};

/** ID 能力：委托 Id 静态实现（进程级 counter 单一 owner 不变）。 */
const ids: HostIds = {
  next: (prefix) => Id.id(prefix),
};

/** 环境能力：委托 KernelEnv（env 单入口不变）。 */
const env: HostEnv = {
  current: () => KernelEnv.current(),
  raw: (name: EnvName) => KernelEnv.raw(name),
  text: (name: EnvName, fallback?: string) => KernelEnv.text(name, fallback),
  int: (name: EnvName, fallback: number, min?: number) => KernelEnv.int(name, fallback, min),
  bool: (name: EnvName, fallback: boolean) => KernelEnv.bool(name, fallback),
  childProcess: () => KernelEnv.childProcess(),
  withSnapshot: (environment, execute) => KernelEnv.withSnapshot(environment, execute),
};

/** 限制能力：委托 runtimeLimits 单例。 */
const limits: HostLimits = {
  httpMaxConnections: (config: RuntimeLimitsConfig | undefined) => runtimeLimits.httpMaxConnections(config),
};

/** 归属目录能力：委托 AttestHome。 */
const home: HostHome = {
  dir: () => AttestHome.dir(),
  sessionsDir: () => AttestHome.sessionsDir(),
  tmpRoot: () => AttestHome.tmpRoot(),
};

/** 端口能力：委托 SafePort。 */
const ports: HostPorts = {
  acquire: (host) => SafePort.acquire(host),
  isBlocked: (port) => SafePort.isBlocked(port),
};

/** 进程能力：委托 ProcessTreeKiller。 */
const processes: HostProcesses = {
  killPid: (pid) => ProcessTreeKiller.killPid(pid),
};

/** 鉴权能力：工厂委托 ServerAuthGuard 构造，静态判定委托同名方法。 */
const auth: HostAuth = {
  create: (token, allowedOrigins, allowedHosts): HostAuthGuard => {
    const guard = new ServerAuthGuard(token, allowedOrigins, allowedHosts);
    return {
      enabled: guard.enabled,
      verify: (request: HostAuthRequest, allowQueryToken?: boolean) =>
        guard.verify(request as IncomingMessage, allowQueryToken),
    };
  },
  normalizeHost: (host) => ServerAuthGuard.normalizeHost(host),
  bindHostAllowList: (bindHost) => ServerAuthGuard.bindHostAllowList(bindHost),
  isLoopback: (host) => ServerAuthGuard.isLoopback(host),
  assertBindSafe: (host, token) => ServerAuthGuard.assertBindSafe(host, token),
  generateToken: () => ServerAuthGuard.generateToken(),
  cookieHeader: (token) => ServerAuthGuard.cookieHeader(token),
  tokenEnv: ENV.serveToken, // 与 ServerAuthGuard.TOKEN_ENV 同值（登记表唯一真源）
  cookieName: ServerAuthGuard.COOKIE_NAME,
  defaultHost: ServerAuthGuard.DEFAULT_HOST,
};

/** 挂起请求能力：委托 PendingRequestFactory 纯算法。 */
const pending: HostPendingRequests = {
  digestOf: (args) => PendingRequestFactory.digestOf(args),
  newResumeToken: () => PendingRequestFactory.newResumeToken(),
  approval: (input) => PendingRequestFactory.approval(input),
  assertResumeMatches: (
    pendingItem: Pick<PendingRequest, 'requestId' | 'resumeToken'> & Partial<Pick<PendingRequest, 'kind'>>,
    command: ResumeCommand,
  ) => PendingRequestFactory.assertResumeMatches(pendingItem, command),
};

/** 恢复现场能力：委托 AgentResumeGate 同一静态 scope（kernel 写入、协议读取共享）。 */
const resume: HostResumeGate = {
  currentTool: () => AgentResumeGate.currentTool(),
};

/** 传输构造能力：委托 LineTransport（I/O + 日志实现留在 kernel，协议层只认 Transport 契约）。 */
const transports: HostTransports = {
  line: (readLine, writeLine, onClose) => new LineTransport(readLine, writeLine, onClose),
};

/**
 * 宿主能力门面默认实现（组合根装配）。
 *
 * 全部能力委托给 kernel 现有实现，保持进程级状态 owner 不变（counter/tokenStorage/AsyncLocalStorage）。
 * 协议层只认 {@link HostFacade} 契约，编译期由本类保证全能力齐备；测试可注入 partial fake。
 */
export class DefaultHostFacade implements HostFacade {
  public readonly log = logger;
  public readonly ids = ids;
  public readonly env: HostEnv;
  public readonly limits: HostLimits;

  public constructor(startup?: Pick<RuntimeStartupPolicy, 'envSnapshot' | 'httpMaxConnections'>) {
    if (startup === undefined) {
      this.env = env;
      this.limits = limits;
      return;
    }
    const snapshot = startup.envSnapshot;
    this.env = {
      current: () => snapshot,
      raw: (name) => snapshot[name],
      text: (name, fallback) => KernelEnv.withSnapshot(snapshot, () => KernelEnv.text(name, fallback)),
      int: (name, fallback, min) => KernelEnv.withSnapshot(snapshot, () => KernelEnv.int(name, fallback, min)),
      bool: (name, fallback) => KernelEnv.withSnapshot(snapshot, () => KernelEnv.bool(name, fallback)),
      childProcess: () => KernelEnv.childProcess(snapshot),
      withSnapshot: env.withSnapshot,
    };
    this.limits = {
      httpMaxConnections: (config) => config?.http?.maxConnections === undefined
        ? startup.httpMaxConnections
        : runtimeLimits.httpMaxConnections(config, snapshot),
    };
  }

  public readonly home = home;
  public readonly ports = ports;
  public readonly processes = processes;
  public readonly auth = auth;
  public readonly pending = pending;
  public readonly resume = resume;
  public readonly transports = transports;
}
