import type { WorkspaceTrustIgnoreReason } from "./workspaceTrustIgnoreReason.ts";
import type { WorkspaceTrustSource } from "./workspaceTrustSource.ts";

/** 一条被忽略的工作区配置。 */
export interface WorkspaceTrustIgnoredKey {
  /** 配置键（顶层 key）。 */
  readonly key: string;
  /** 来源层。 */
  readonly source: WorkspaceTrustSource;
  /** 忽略原因。 */
  readonly reason: WorkspaceTrustIgnoreReason;
  /** 人类可读摘要（不回显密钥值）。 */
  readonly summary: string;
}
