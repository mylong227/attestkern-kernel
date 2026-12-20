import type { TaintLevel } from './taintLevel.ts';

/**
 * 污点状态快照（阶段4-d-6-b，ADR-007 第 3 类）：折叠器产出的只读视图。
 *
 * core（CTA 执行器 / 信封构建）只消费本接口，不 import `ContextTaint` 实现；
 * `ContextTaint` 实例结构兼容本接口（level / chunkCount / truncated / 两个摘要读数）。
 */
export interface TaintSnapshot {
  /** 当前污点级。 */
  readonly level: TaintLevel;
  /** 已摄入段数（含已被窗口淘汰的段；单调递增）。 */
  readonly dataPlaneChunkCount: number;
  /** 数据面是否发生过截断（单段超限或窗口淘汰）。 */
  readonly dataPlaneTruncated: boolean;
  /** 数据面 Merkle 根（含承诺叶子）。 */
  merkleRoot(): string;
  /** 系统提示摘要：`SHA256(JCS(systemParts))`。 */
  systemPromptDigest(): string;
}
