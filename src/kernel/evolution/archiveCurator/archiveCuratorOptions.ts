import type { Candidate, CandidateArchivePort } from "../../../contracts/ports/runtime/evolution.ts";
import type { EliteReentryDiscovery } from "../eliteReentryDiscovery.ts";

/** 档案管理员选项。 */
export interface ArchiveCuratorOptions {
  /** 候选档案端口。 */
  readonly archive: CandidateArchivePort;
  /** 精英重入发现引擎（缺省 = 复活者不重入，只归档）。 */
  readonly reentry?: EliteReentryDiscovery | undefined;
  /** 工况桶键派生（缺省 = 候选来源算子前缀，如 `twist:a+b` → `twist`）。 */
  readonly bucketFor?: ((candidate: Candidate) => string) | undefined;
  /** 同一候选复活复核次数上限（默认 3；超限退役停复活）。 */
  readonly maxRecheckAttempts?: number | undefined;
}
