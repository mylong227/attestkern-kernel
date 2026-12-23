import type { RuntimeStartupPolicy } from '../../contracts/ports/runtime/runtimeStartupPolicy.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import type { HostIds } from '../../contracts/ports/host/hostIds.ts';
import type { HostEnv } from '../../contracts/ports/host/hostEnv.ts';
import type { HostLimits } from '../../contracts/ports/host/hostLimits.ts';
import type { HostHome } from '../../contracts/ports/host/hostHome.ts';
import type { HostProcesses } from '../../contracts/ports/host/hostProcesses.ts';
import type { HostPendingRequests } from '../../contracts/ports/host/hostPendingRequests.ts';
import type { HostResumeGate } from '../../contracts/ports/host/hostResumeGate.ts';
import type { HostTransports } from '../../contracts/ports/host/hostTransports.ts';
import type { RuntimeLimitsConfig } from '../../contracts/ports/config/runtimeLimits/runtimeLimitsConfig.ts';
import type { PendingRequest } from '../../contracts/ports/runtime/agent/pendingRequest.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import { Id } from '../util/id.ts';
import { KernelEnv } from '../config/kernelEnv.ts';
import { runtimeLimits } from '../util/runtimeLimits.ts';
import { AttestHome } from '../util/attestHome.ts';
import { ProcessTreeKiller } from '../adapters/tool/shell/processTreeKiller.ts';
import { PendingRequestFactory } from '../core/pendingRequestFactory.ts';
import { AgentResumeGate } from '../core/agent/agentResumeGate.ts';
import { hostServices } from './workbenchHostFactory.ts';
import { LineTransport } from '../transport/lineTransport.ts';

/** ID 能力：委托 Id 静态实现（进程级 counter 单一 owner 不变）。 */
const ids: HostIds = {
  next: (prefix) => Id.id(prefix),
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

/** 进程能力：委托 ProcessTreeKiller。 */
const processes: HostProcesses = {
  killPid: (pid) => ProcessTreeKiller.killPid(pid),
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
  public readonly log = hostServices.log;
  public readonly ids = ids;
  public readonly env: HostEnv;
  public readonly limits: HostLimits;

  public constructor(startup?: Pick<RuntimeStartupPolicy, 'envSnapshot' | 'httpMaxConnections'>) {
    if (startup === undefined) {
      this.env = hostServices.env;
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
      withSnapshot: hostServices.env.withSnapshot,
    };
    this.limits = {
      httpMaxConnections: (config) => config?.http?.maxConnections === undefined
        ? startup.httpMaxConnections
        : runtimeLimits.httpMaxConnections(config, snapshot),
    };
  }

  public readonly home = home;
  public readonly ports = hostServices.ports;
  public readonly processes = processes;
  public readonly auth = hostServices.auth;
  public readonly pending = pending;
  public readonly resume = resume;
  public readonly transports = transports;
}
