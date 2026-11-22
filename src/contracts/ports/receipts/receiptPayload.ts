/**
 * 回执载荷契约（M5 立信）。
 *
 * 对齐 IETF draft-marques-asqav-compliance-receipts 的**字段语义**（单 issuer 线性链、
 * 规范化字节哈希、前驱绑定）；可选字段 `retentionUntil` / `counterpartyBinding` 已进入载荷，
 * 策略检查见 `ReceiptPolicy`。**明确不做**：法律合规声明（未实现项清单见 docs/SECURITY.md）。
 *
 * 措辞纪律：本模块「可用于支撑 EU AI Act Art.12(1) 的自动记录义务」，不宣称「合规」。
 */

/** 回执记录的动作（agent 执行面的事实，不含敏感正文——argsDigest 是参数的哈希摘要）。 */
export type ReceiptAction =
  | {
      readonly kind: 'tool_call';
      readonly toolName: string;
      /** 工具参数的 SHA-256 hex 摘要（参数正文可含敏感值，不入回执）。 */
      readonly argsDigest: string;
      readonly ok: boolean;
    }
  | {
      readonly kind: 'model_call';
      readonly model: string;
      /** 该次调用的消息预算指纹（JCS 摘要），不是消息正文。 */
      readonly promptDigest: string;
      readonly ok: boolean;
    }
  | {
      readonly kind: 'checkpoint';
      readonly label: string;
      readonly eventCount: number;
    };

/** 回执载荷：链式哈希的**输入**（payloadHash = SHA256(utf8(JCS(payload)))）。 */
export interface ReceiptPayload {
  /** 链内唯一 id（uuid）。 */
  readonly receiptId: string;
  /** 签发方身份（单 issuer 单链——同一 issuerId 不得出现分叉）。 */
  readonly issuerId: string;
  /** 会话 id（审计包按会话组织）。 */
  readonly sessionId: string;
  /** 链内序号，从 1 单调递增，无空洞。 */
  readonly seq: number;
  /** ISO 8601 时间戳（签发时刻）。 */
  readonly timestamp: string;
  /** 前驱载荷的 SHA-256 hex；创世回执 = 64 个 '0'（全零创世，对齐草案）。 */
  readonly previousReceiptHash: string;
  /** 动作本体。 */
  readonly action: ReceiptAction;
  /** 保留期截止（ISO 8601；缺省 = 调用方未承诺保留期）。 */
  readonly retentionUntil?: string | undefined;
  /** 跨 agent 委托绑定（envelope_hash 指向对方审计信封；缺省 = 未绑定）。 */
  readonly counterpartyBinding?: { readonly envelopeHash: string } | undefined;
}
