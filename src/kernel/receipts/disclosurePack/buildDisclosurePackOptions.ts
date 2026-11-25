import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { DisclosurePackRun } from "./disclosurePackRun.ts";

/** 构建选项。 */
export interface BuildDisclosurePackOptions {
  readonly runs: readonly DisclosurePackRun[];
  /** issuer 全局回执链（跨会话共享）；按证书绑定裁剪为必需前缀。 */
  readonly receipts?: readonly ActionReceipt[] | undefined;
  readonly exportedAt?: string | undefined;
}
