import type { WorkspaceTrustMode } from './workspaceTrustMode.ts';
import type { WorkspaceTrustIgnoredKey } from "./workspaceTrustIgnoredKey.ts";

/** 工作区信任决策。 */
export interface WorkspaceTrustDecision {
  /** 最终模式。 */
  readonly mode: WorkspaceTrustMode;
  /** 工作区绝对路径（展示用；信任存储的键是 realpath）。 */
  readonly workspace: string;
  /** 工作区配置指纹（项目配置 + profile + bundle patch 的内容哈希）。 */
  readonly configHash: string;
  /** 工作区请求的权威键（无论是否被信任，用于发现式清单）。 */
  readonly requested: readonly WorkspaceTrustIgnoredKey[];
  /** 实际被忽略的键（restricted 下为全部权威键；trusted 下只看 policy floor）。 */
  readonly ignored: readonly WorkspaceTrustIgnoredKey[];
  /** 是否本次显式授权（`--trust-workspace`）并已写入信任存储。 */
  readonly granted: boolean;
  /** 信任存储读写告警（损坏/写失败等），调用方可原样打印。 */
  readonly warnings: readonly string[];
}
