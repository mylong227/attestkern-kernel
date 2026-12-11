import type { ToolsLimits } from '../../../../../contracts/ports/config/runtimeLimits/toolsLimits.ts';

/** web_fetch 用到的限额子集（配置段 limits.tools 的投影）。 */
export type WebFetchLimits = Pick<ToolsLimits, 'webFetchTimeoutMs' | 'webFetchMaxBytes'>;
