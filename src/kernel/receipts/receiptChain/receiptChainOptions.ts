import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { AnchorPort } from "../../../contracts/ports/receipts/anchorPort.ts";
import type { ReceiptSigner } from "./receiptSigner.ts";

/** 回执链选项。 */
export interface ReceiptChainOptions {
  /** 链身份（issuerId；必须非空——单 issuer 线性链的身份）。 */
  readonly issuerId: string;
  /** 签名端口（可选；缺省回执如实未签名）。 */
  readonly signer?: ReceiptSigner | undefined;
  /** 锚定端口（可选；缺省回执如实无锚）。 */
  readonly anchor?: AnchorPort | undefined;
  /** 时钟（可注入，测试用）；缺省系统时钟。 */
  readonly now?: (() => string) | undefined;
  /** 缺省保留天数（写入 retentionUntil；缺省不承诺保留期）。 */
  readonly retentionDays?: number | undefined;
  /**
   * 接管既有回执（跨重启续链）：必须满足同 issuer、seq 从 1 连续、前驱哈希逐条相接。
   * 不满足即抛错（fail-closed）——审计链不接受「看起来能接上」的猜测。
   */
  readonly previous?: readonly ActionReceipt[] | undefined;
  /**
   * 既有链存档路径（可选；2026-11-10 启动峰值收尾）。
   *
   * 提供后从文件**逐行流式**接管，构造期内存峰值 O(1)（只保留热窗口）；
   * 与 `previous` 二选一（优先本项）。校验口径与 `adopt` 完全一致。
   */
  readonly previousPath?: string | undefined;
  /**
   * 全链存档路径（可选；2026-11-10 信息保全）。
   *
   * 提供后：`append` 先写该 JSONL 再推进内存；内存只保留最近 `hotWindow` 条；
   * `export()` 从存档重放全链（条数/链尾哈希必须与内存记账一致，否则 fail-closed）。
   * 不提供则退回旧的全量内存行为（第三方/测试形态）。
   */
  readonly persistPath?: string | undefined;
  /** 内存热回执数上限（缺省 {@link ReceiptChain.DEFAULT_HOT_WINDOW}）。 */
  readonly hotWindow?: number | undefined;
}
