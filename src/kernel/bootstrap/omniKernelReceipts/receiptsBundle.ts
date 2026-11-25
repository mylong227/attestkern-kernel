import type { ReceiptSigner } from "../../receipts/receiptChain.ts";
import { ActionReceiptRecorder } from "../omniKernelEventPorts.ts";
import type { OmniKernelReceiptsHandle } from "../omniKernelTypes.ts";

/** 回执装配结果：对外句柄 + 内部观察者。 */
export interface ReceiptsBundle {
  readonly handle: OmniKernelReceiptsHandle;
  readonly recorder: ActionReceiptRecorder;
  readonly signer: ReceiptSigner | undefined;
  readonly certificatesDir: string | undefined;
}
