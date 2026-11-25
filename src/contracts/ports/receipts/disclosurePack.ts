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
import type { ActionReceipt } from './actionReceipt.ts';
export type { DisclosedEvent } from "./disclosurePack/disclosedEvent.ts";
export type { DisclosurePackProblem } from "./disclosurePack/disclosurePackProblem.ts";
export type { DisclosurePackProblemCode } from "./disclosurePack/disclosurePackProblemCode.ts";
export type { DisclosurePackSession } from "./disclosurePack/disclosurePackSession.ts";
export type { DisclosurePackVerdict } from "./disclosurePack/disclosurePackVerdict.ts";
export type { SignedDisclosurePack } from "./disclosurePack/signedDisclosurePack.ts";

import type { DisclosurePackSession } from "./disclosurePack/disclosurePackSession.ts";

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

export type { DisclosedReceipt } from './disclosurePack/disclosedReceipt.ts';
