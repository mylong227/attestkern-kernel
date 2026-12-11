import type { AnchorPort } from "../../../contracts/ports/receipts/anchorPort.ts";
import type { ReceiptSigner } from "../../receipts/receiptChain.ts";
import type { ReceiptPersistOptions } from '../receiptPersistence/receiptPersistOptions.ts';

/** 回执选项。 */
export interface AttestKernelReceiptOptions {
  /** 链身份（缺省 `attestkern`；单 issuer 单链）。 */
  readonly issuerId?: string | undefined;
  /** 自定义签名器（缺省现场生成 Ed25519；与 `sign: false` 互斥）。 */
  readonly signer?: ReceiptSigner | undefined;
  /** 是否签名（缺省 true；`false` 时回执如实 `signature: null`，不可 `signSummary`）。 */
  readonly sign?: boolean | undefined;
  /** RFC 3161 锚定端口（缺省不锚定，回执 `anchors: []`）。 */
  readonly anchor?: AnchorPort | undefined;
  /** 是否自动为每次工具调用记一条回执（缺省 true）。 */
  readonly toolCalls?: boolean | undefined;
  /**
   * 跨重启持久化：`true` 落 `<workspace>/.attestkern/receipts`；也可给目录 / `.jsonl` 路径 /
   * `{dir,path,keyPath}`。缺省 false（纯内存，行为与上一版一致）。
   */
  readonly persist?: boolean | string | ReceiptPersistOptions | undefined;
  /**
   * 运行级执行证书（M14）：`true` 时每个 `runTask/resume/fork` 结束自动签发并落盘
   * （目录缺省在回执存档旁 `certificates/`）；也可给目录路径。缺省 false。
   * 需要签名器（`sign:false` 时无法签发，显式调用 `kernel.certificate()` 会抛错）。
   */
  readonly certificates?: boolean | string | undefined;
}
