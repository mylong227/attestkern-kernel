/**
 * 上下文污点隔离（Context Taint Isolation，CTA）契约。
 *
 * 对齐 IETF WIMSE `draft-durga-wimse-ctx-isolation-00` 的**可执行子集**：
 * 记录「触发本次控制面调用的数据面上下文污点级 + 工具效果类」，
 * 对 `STATE_MUTATING` / `PRIVILEGED_ACTUATE` 的调用要求 step-up 回执。
 *
 * 诚实边界：污点级来自本仓可观测的来源分类（工具输出来源），不是对模型内部推理的
 * 数据流分析；`UNTRUSTED_INGESTED` 表示「本 context epoch 摄入过不可信来源」，不表示
 * 「模型一定被注入」。回执只证明「某个审批者批准了这次具体请求」，不证明数据本身可信。
 */

/** 污点格（单调不降；`reset` 开新 epoch 才回到 TRUSTED_ONLY）。 */
export type TaintLevel =
  | 'TRUSTED_ONLY'
  | 'MIXED_TAINT'
  | 'UNTRUSTED_INGESTED'
  | 'QUARANTINED';

/** 工具效果类（决定是否需要 step-up）。 */
export type ToolEffectClass = 'READ_ONLY' | 'STATE_MUTATING' | 'PRIVILEGED_ACTUATE';

/** CTA 生效模式：off 不跑 / shadow 记录不拦 / enforce 无回执即拒。 */
export type CtaMode = 'off' | 'shadow' | 'enforce';

/** 签名信封（Ed25519；JCS 规范化后签名）。 */
export interface TaintSignature {
  readonly alg: 'Ed25519';
  readonly kid: string;
  /** base64（`AgentIdentityPort.sign` 的同一编码）。 */
  readonly sig: string;
}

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

/** step-up 审批回执（独立于「本会话已批准」；绑定具体 requestDigest）。 */
export interface StepUpReceipt {
  readonly receiptId: string;
  readonly decisionId: string;
  readonly requestDigest: string;
  readonly approverId: string;
  readonly approvedAt: string;
  readonly expiresAt: string;
  /** 审批范围（工具名 / 资源前缀；空数组 = 未限定，仅对该请求有效）。 */
  readonly scope: readonly string[];
  readonly signature?: TaintSignature | undefined;
}

/** CTA 复核问题码。 */
export type TaintProblemCode =
  | 'MISSING_FIELD'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'SIGNATURE_INVALID'
  | 'SIGNATURE_UNCHECKED'
  | 'TAINTED_WITHOUT_STEP_UP'
  | 'EFFECT_CLASS_UNKNOWN';

/** 单条 CTA 复核问题。 */
export interface TaintProblem {
  readonly code: TaintProblemCode;
  readonly detail: string;
}

/** CTA 复核结论。 */
export interface TaintVerdict {
  readonly ok: boolean;
  readonly problems: readonly TaintProblem[];
}

/** step-up 请求（由 CTA 在执行前发起；宿主接审批/策略引擎）。 */
export interface StepUpRequest {
  readonly decisionId: string;
  readonly toolName: string;
  readonly requestDigest: string;
  readonly taintLevel: TaintLevel;
  readonly effectClass: ToolEffectClass;
}

/** step-up 回执端口：必须绑定到具体请求；返回 undefined 表示未批准。 */
export interface StepUpPort {
  authorize(request: StepUpRequest): Promise<StepUpReceipt | undefined>;
}
