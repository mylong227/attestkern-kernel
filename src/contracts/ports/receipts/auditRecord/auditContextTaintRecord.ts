import type { TaintLevel } from '../../security/contextTaint/taintLevel.ts';
import type { ToolEffectClass } from '../../security/contextTaint/toolEffectClass.ts';

/** 上下文污点记录（CTA）：执行前记录本次调用的污点级 / 效果类 / 数据面 Merkle 根。 */
export interface AuditContextTaintRecord {
  readonly kind: 'context_taint';
  readonly at: string;
  readonly invocationId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly taintLevel: TaintLevel;
  readonly effectClass: ToolEffectClass;
  /** 数据面承诺根（窗口叶子 + 段数/截断/累计摘要承诺叶子，见 `ContextTaint.merkleRoot`）。 */
  readonly dataPlaneMerkleRoot: string;
  /** 数据面已摄入段数（含窗口淘汰的；R4/p06-5）。 */
  readonly dataPlaneChunkCount?: number | undefined;
  /** 数据面是否发生截断/窗口淘汰（R4/p06-5：覆盖范围如实可读）。 */
  readonly dataPlaneTruncated?: boolean | undefined;
  readonly systemPromptDigest: string;
  readonly stepUpReceiptHash?: string | undefined;
}
