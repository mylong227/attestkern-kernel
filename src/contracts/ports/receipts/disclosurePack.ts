/**
 * 选择性披露包（M18）：**只交子集仍可验**的最小披露交付物。
 *
 * 为什么需要：审计包（M16/M17）交付完整事件流——收证方拿到全部内容，披露方
 * 失去最小化披露的能力（事件流里有与本次争议无关的敏感载荷）。选择性披露包
 * 把 M14 的 Merkle 包含证明从证书内部升格为**交付语义**：
 *
 *   - 披露方只为选中的事件附带包含证明，其余事件**不出包**；
 *   - 收证方拿「子集事件 + 证书 + 回执链前缀」即可离线复核——每条披露事件
 *     经包含证明锚定回已签证书的 Merkle 根，完整性/顺序/条数承诺不变；
 *   - 回执链只携带**从第 1 条到最大绑定条数的前缀**（单 issuer 单链的固有
 *     取舍：中间回执不可跳过，否则 `previousReceiptHash` 断裂）。
 *
 * 诚实边界：包含证明不证明「未披露事件不存在」——收证方只知道证书承诺了
 * `eventCount` 条事件、本包能验其中 K 条；未披露部分的内容与存在性由披露方
 * 自行承担（完整性证明 ≠ 披露义务）。回执链前缀含未披露会话的动作回执，
 * 这是单链设计的固有泄露面。来源未证明的语义与审计包一致：签名存在而无
 * 信任根 ⇒ `UNPROVEN_ORIGIN`，绝不谎报已验。
 */
import type { SessionEvent } from '../runtime/event.ts';
import type { ActionReceipt, ReceiptSignature } from './actionReceipt.ts';
import type { ExecutionCertificate, MerkleInclusionProof } from './executionCertificate.ts';

/** 单条披露事件：事件本体 + 它在证书 Merkle 树中的包含证明。 */
export interface DisclosedEvent {
  /** 披露的事件（完整内容）。 */
  readonly event: SessionEvent;
  /** 该事件对证书 `eventRoot` 的包含证明。 */
  readonly proof: MerkleInclusionProof;
}

/** 单个会话的披露材料。 */
export interface DisclosurePackSession {
  /** 会话 id（必须与证书及披露事件的 sessionId 一致）。 */
  readonly sessionId: string;
  /** 该会话的执行证书（Merkle 根/条数在此，签名由整包签名承担）。 */
  readonly certificate: ExecutionCertificate;
  /** 披露的子集事件（按事件下标升序、去重）。 */
  readonly disclosed: readonly DisclosedEvent[];
}

/** 选择性披露包（未签名）。 */
export interface DisclosurePack {
  /** 交付物判别（CLI 据此选择复核器）。 */
  readonly kind: 'disclosure-pack';
  /** 格式版本（当前 1）。 */
  readonly version: 1;
  /** 导出时刻（ISO 8601）。 */
  readonly exportedAt: string;
  /** 会话披露材料（sessionId 唯一）。 */
  readonly sessions: readonly DisclosurePackSession[];
  /**
   * 可选：issuer 全局回执链**前缀**（从第 1 条到各证书最大绑定条数）。
   * 任一证书绑定回执而包内无此前缀 ⇒ 复核失败（绑定成了不可核对的悬空承诺）。
   */
  readonly receipts?: readonly ActionReceipt[] | undefined;
}

/** 已签名披露包（对 `JCS(pack)` 签名）。 */
export interface SignedDisclosurePack {
  readonly pack: DisclosurePack;
  readonly signature: ReceiptSignature;
}

/** 披露包复核问题码（机读）。 */
export type DisclosurePackProblemCode =
  | 'MALFORMED_PACK'
  | 'DUPLICATE_SESSION'
  | 'SESSION_MISMATCH'
  | 'CERTIFICATE_INVALID'
  | 'PROOF_INVALID'
  | 'RECEIPTS_INVALID'
  | 'RECEIPT_BINDING_MISMATCH'
  | 'SIGNATURE_INVALID'
  | 'UNPROVEN_ORIGIN';

/** 单条复核问题。 */
export interface DisclosurePackProblem {
  readonly code: DisclosurePackProblemCode;
  readonly detail: string;
}

/** 复核结论。 */
export interface DisclosurePackVerdict {
  readonly ok: boolean;
  readonly problems: readonly DisclosurePackProblem[];
  /**
   * 整包签名是否被实际验证（2026-11-13 二轮审查：诚实标记——无签名或无信任根时为
   * false，ok:true 只代表结构复核通过，不得当作密码学证据引用）。
   */
  readonly signatureChecked: boolean;
}
