import type { TaintLevel } from './taintLevel.ts';
import type { TaintSignature } from "./taintSignature.ts";
import type { ToolEffectClass } from "./toolEffectClass.ts";

/** 一次控制面调用的上下文污点证明（CTA 信封）。 */
export interface TaintAttestation {
  readonly ctaVersion: '1.0';
  readonly invocationId: string;
  readonly parentTraceRef: string;
  readonly systemPromptDigest: string;
  /**
   * 数据面承诺根：窗口内各段叶子 + 一枚「累计段数/截断标志/累计链摘要」承诺叶子。
   *
   * R4/p06-5：根不再只覆盖「最后 256 段 × 每段 4096 字符」而不作声明——不同数据面
   * 不会得到同一根；覆盖范围由下面两个字段如实给出。
   */
  readonly dataPlaneMerkleRoot: string;
  /**
   * 已摄入的数据面条数（含已被滚动窗口淘汰的；单调递增）。
   *
   * 旧信封没有该字段 ⇒ 可选；验证器在字段存在时做形状/语义复核（见 `TaintAttestationBuilder.verify`）。
   */
  readonly dataPlaneChunkCount?: number | undefined;
  /**
   * 数据面是否发生过截断（单段超过 4096 字符，或窗口淘汰过段）。
   *
   * `true` = 根**不承诺**全部原始内容（只承诺承诺叶子里的累计链摘要，无法还原原文）。
   */
  readonly dataPlaneTruncated?: boolean | undefined;
  readonly taintLatticeLevel: TaintLevel;
  readonly toolEffectClass: ToolEffectClass;
  readonly stepUpReceiptHash?: string | undefined;
  /** Unix 秒。 */
  readonly iat: number;
  readonly exp: number;
  readonly signature?: TaintSignature | undefined;
}
