import type { ReceiptSigner } from "../../receipts/receiptChain.ts";
import { ActionReceiptRecorder } from '../attestKernelEventPorts/actionReceiptRecorder.ts';
import type { AttestKernelReceiptsHandle } from '../attestKernelTypes/attestKernelReceiptsHandle.ts';

/** 回执装配结果：对外句柄 + 内部观察者。 */
export interface ReceiptsBundle {
  readonly handle: AttestKernelReceiptsHandle;
  readonly recorder: ActionReceiptRecorder;
  readonly signer: ReceiptSigner | undefined;
  readonly certificatesDir: string | undefined;
}
