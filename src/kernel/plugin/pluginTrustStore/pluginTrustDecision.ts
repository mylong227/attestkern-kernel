import type { PluginDescriptor } from '../manifest/pluginDescriptor.ts';
import type { PluginTrustProblemCode } from "./pluginTrustProblemCode.ts";

/**
 * 装载期信任判定结果。
 *
 * `trusted:false` 时调用方必须按**不可信**处理（进 Worker 隔离）并留日志——
 * 拒绝加载会把本地开发插件一并打死，静默宿主 import 则是本记录要防的提权路径。
 */
export interface PluginTrustDecision {
  /** 记录存在且磁盘清单摘要与安装时一致。 */
  readonly trusted: boolean;
  readonly releaseId?: string;
  /** 记录里声明的**安装来源**（trusted 时给出）。 */
  readonly source?: PluginDescriptor['source'] | undefined;
  /** 不可信原因码（trusted 时缺省）。 */
  readonly code?: PluginTrustProblemCode | undefined;
  /** 人读明细（日志用；含记录路径，便于定位）。 */
  readonly detail?: string | undefined;
}
