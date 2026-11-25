
import type { CompactionAuditEvidence } from "./compactionState/compactionAuditEvidence.ts";
export type { CompactionAuditEvidence } from "./compactionState/compactionAuditEvidence.ts";
export type { CompactionSignalEvidence } from "./compactionState/compactionSignalEvidence.ts";

import type { CompactionSignalEvidence } from "./compactionState/compactionSignalEvidence.ts";

/**
 * 压缩状态（V2 游标）：已被摘要覆盖的前缀长度 + 前缀指纹。持久化后可跨步复用摘要。
 *
 * alpha.21 起可选携带 `audit` / `signals`：压缩发生时的 shadow 证据随游标写入事件日志，
 * 供上下文面板如实呈现（缺省字段 = 旧游标 / 降级路径，不伪造）。
 */
export interface CompactionState {
  /** 原始投影消息序列中被摘要覆盖的消息数（前缀长度）。 */
  readonly compactedUpTo: number;
  /** 前缀指纹（djb2），用于校验投影前缀未漂移。 */
  readonly headHash: string;
  /** 摘要文本。 */
  readonly summary: string;
  /** 状态审计证据（可选；旧游标没有）。 */
  readonly audit?: CompactionAuditEvidence | undefined;
  /** 触发信号证据（可选；旧游标没有）。 */
  readonly signals?: CompactionSignalEvidence | undefined;
}
