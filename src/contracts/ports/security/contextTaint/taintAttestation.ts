import type { TaintLevel } from "../contextTaint.ts";
import type { TaintSignature } from "./taintSignature.ts";
import type { ToolEffectClass } from "./toolEffectClass.ts";

/** 一次控制面调用的上下文污点证明（CTA 信封）。 */
export interface TaintAttestation {
  readonly ctaVersion: '1.0';
  readonly invocationId: string;
  readonly parentTraceRef: string;
  readonly systemPromptDigest: string;
  readonly dataPlaneMerkleRoot: string;
  readonly taintLatticeLevel: TaintLevel;
  readonly toolEffectClass: ToolEffectClass;
  readonly stepUpReceiptHash?: string | undefined;
  /** Unix 秒。 */
  readonly iat: number;
  readonly exp: number;
  readonly signature?: TaintSignature | undefined;
}
