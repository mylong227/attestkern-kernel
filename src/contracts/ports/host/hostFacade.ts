import type { HostLogger } from './hostLogger.ts';
import type { HostIds } from './hostIds.ts';
import type { HostEnv } from './hostEnv.ts';
import type { HostLimits } from './hostLimits.ts';
import type { HostHome } from './hostHome.ts';
import type { HostPorts } from './hostPorts.ts';
import type { HostProcesses } from './hostProcesses.ts';
import type { HostAuth } from './hostAuth.ts';
import type { HostPendingRequests } from './hostPendingRequests.ts';
import type { HostResumeGate } from './hostResumeGate.ts';
import type { HostTransports } from './hostTransports.ts';

/**
 * 宿主能力门面（阶段3步骤3.4-c3-f，protocols-host 收官）。
 *
 * 协议层取用内核基础设施（日志/ID/环境/限制/归属目录/端口/进程/鉴权/挂起请求/恢复现场）的
 * **唯一合法边**，取代 `kernel/protocolsSupport.ts` 支撑面。组合根装配全部真实能力并注入，
 * 协议层按类只取所需子端口，不 import 任何 kernel 内部实现。
 *
 * 各子端口按能力分组（非参数袋）：每个协议类只声明并注入它实际使用的子端口，缺必需端口时
 * fail-closed（与 ADR-006 审计语义一致）。测试可注入 fake 隔离，无需静态 reset。
 */
export interface HostFacade {
  readonly log: HostLogger;
  readonly ids: HostIds;
  readonly env: HostEnv;
  readonly limits: HostLimits;
  readonly home: HostHome;
  readonly ports: HostPorts;
  readonly processes: HostProcesses;
  readonly auth: HostAuth;
  readonly pending: HostPendingRequests;
  readonly resume: HostResumeGate;
  readonly transports: HostTransports;
}
