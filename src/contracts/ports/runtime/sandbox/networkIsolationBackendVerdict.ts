import type { NetworkIsolationCapability } from './networkIsolationCapability.ts';

/** 后端解析裁决：能力自述 + 机读原因码。 */
export interface NetworkIsolationBackendVerdict {
  readonly capability: NetworkIsolationCapability;
  readonly reasons: readonly string[];
  /** 是否实际注入了后端并成功探测（false = 能力自述为降级档）。 */
  readonly promoted: boolean;
}
