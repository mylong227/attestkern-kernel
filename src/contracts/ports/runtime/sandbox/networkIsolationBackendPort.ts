import type { NetworkIsolationProbe } from './networkIsolationProbe.ts';

/**
 * 网络隔离后端探测端口（B+ 方案 P2，预留、不默认绑定）。
 *
 * 宿主注入真实 canary 探针（执行原生 socket 绕过代理的试验），内核只消费结构化结果。
 * 内核不内置任何 OS 后端绑定（WFP / MXC / AppContainer / Landlock TCP / gVisor 由宿主实现此端口注入），
 * 也不 spawn 进程——探测的执行与凭据留在边界外，内核只做 fail-closed 判定。
 */
export interface NetworkIsolationBackendPort {
  /** 后端唯一标识（如 `wfp` / `appcontainer` / `mxc` / `landlock-tcp` / `netns-proxy`）。 */
  readonly backendId: string;
  /** 该后端声明支持的平台（process.platform 值）。 */
  readonly platform: string;
  /** 执行一次 canary 探测；异常应由实现方捕获进 {@link NetworkIsolationProbe}。 */
  probe(): NetworkIsolationProbe | Promise<NetworkIsolationProbe>;
}
