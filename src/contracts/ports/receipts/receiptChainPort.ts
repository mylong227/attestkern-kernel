/**
 * 回执链端口（M5 立信）：签发侧把 agent 动作落成线性回执链。
 */
import type { ActionReceipt } from './actionReceipt.ts';
import type { ReceiptAction } from './receiptPayload.ts';

/** 追加请求。 */
export interface ReceiptAppendRequest {
  /** 回执归属会话。 */
  readonly sessionId: string;
  readonly action: ReceiptAction;
  /** 保留期截止（ISO 8601；缺省用链选项 `retentionDays` 或不承诺）。 */
  readonly retentionUntil?: string | undefined;
  /** 跨 agent 委托绑定（缺省不绑定）。 */
  readonly counterpartyBinding?: { readonly envelopeHash: string } | undefined;
}

/**
 * 回执链端口。
 *
 * 线性不变量（`m5-chain-linear`）：同一 issuer 的链是**全序**——每条回执的
 * `payload.previousReceiptHash` 等于链上**前一条**的 payloadHash；并发 append
 * 必须序列化（不得产生分叉）。
 */
export interface ReceiptChainPort {
  /** 追加一条动作回执（原子：前驱哈希取追加时刻链尾）。 */
  append(request: ReceiptAppendRequest): Promise<ActionReceipt>;
  /** 当前链长（已签发回执数）。 */
  length(): number;
  /** 全量导出（审计包用，保持链序）。 */
  export(): readonly ActionReceipt[];
}
