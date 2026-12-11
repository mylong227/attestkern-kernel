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
  readonly dataPlaneMerkleRoot: string;
  readonly systemPromptDigest: string;
  readonly stepUpReceiptHash?: string | undefined;
}
