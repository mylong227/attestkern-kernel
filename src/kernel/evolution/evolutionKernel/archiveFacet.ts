import type { PromotionVerdict } from "../../../contracts/ports/runtime/evolution.ts";
import type { ArchiveUpdateOutcome } from "../archiveCurator.ts";

/**
 * cycle() 对档案侧的最小依赖面：缺档案端口时以零实现顶替（编排结构不变、零行为）。
 * {@link ArchiveCurator} 结构性满足本面。
 */
export interface ArchiveFacet {
  /** 按三段纪律更新档案。 */
  update(verdicts: readonly PromotionVerdict[]): ArchiveUpdateOutcome;
  /** 重入队列长度（缺通道恒 0）。 */
  pending(): number;
}
