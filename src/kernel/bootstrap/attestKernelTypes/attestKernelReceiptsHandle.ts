import type { AuditPack } from "../../../contracts/ports/receipts/auditPack.ts";
import type { SignedReceiptSummary } from '../../../contracts/ports/receipts/receiptSummary/signedReceiptSummary.ts';
import type { ReceiptChain } from "../../receipts/receiptChain.ts";
import type { AttestKernelReceiptBundle } from "./attestKernelReceiptBundle.ts";

/** 回执句柄。 */
export interface AttestKernelReceiptsHandle {
  readonly chain: ReceiptChain;
  readonly issuerId: string;
  /** 是否注入了签名器（false = 回执如实未签名）。 */
  readonly signed: boolean;
  /** 是否注入了锚定器（false = `anchors: []`）。 */
  readonly anchored: boolean;
  /** 是否跨重启持久化（false = 纯内存）。 */
  readonly persisted: boolean;
  /** 是否自动签发运行级执行证书。 */
  readonly certificates: boolean;
  /** 回执存档路径（`persist` 开启时）。 */
  readonly receiptsPath?: string | undefined;
  /** 执行证书目录（`certificates` 开启时）。 */
  readonly certificatesPath?: string | undefined;
  /** 签名私钥路径（`persist` 且签名时；**私钥勿提交**）。 */
  readonly keyPath?: string | undefined;
  /** 等待自动回执队列落链（`close()` 会调用；宿主也可在导出前主动调）。 */
  flush(): Promise<void>;
  /** 当前链的审计包（`{issuerId, exportedAt, receipts}`）。 */
  pack(): AuditPack;
  /** 链尾可信摘要（需签名器；未签名链会抛可行动错误）。 */
  signSummary(): Promise<SignedReceiptSummary>;
  /** 自签场景的信任根（`{ [kid]: SPKI PEM }`）；自定义签名器返回空表。 */
  trustStore(): Readonly<Record<string, string>>;
  /**
   * 把当前链导出为审计包三件套：`pack.json` + `trust.json` +（有签名时）`summary.json`。
   * @param directory 目标目录（缺省 `<workspace>/.attestkern/audit-bundles/<issuer>-<时间>`）。
   * @returns 生成的文件路径。
   */
  exportBundle(directory?: string): Promise<AttestKernelReceiptBundle>;
}
