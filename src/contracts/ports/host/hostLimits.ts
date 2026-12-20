import type { RuntimeLimitsConfig } from '../config/runtimeLimits/runtimeLimitsConfig.ts';

/**
 * 宿主运维限制能力端口（阶段3步骤3.4-c3-f）。
 *
 * 协议层需要内核 HTTP 端点的生效连接上限（`runtimeLimits.httpMaxConnections`），但限制表由
 * 组合根在启动期从数据文件构造并校验，不得让协议层直连实现。本端口由组合根装配，协议层只认此契约。
 */
export interface HostLimits {
  /** 内核 HTTP 端点的生效连接上限（配置 > 环境变量 > 数据默认值）。 */
  httpMaxConnections(config?: RuntimeLimitsConfig): number;
}
