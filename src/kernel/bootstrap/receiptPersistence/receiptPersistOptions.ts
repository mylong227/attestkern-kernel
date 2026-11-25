
/** 持久化选项（`receipts.persist` 的对象形态）。 */
export interface ReceiptPersistOptions {
  /** 存档目录（回执 JSONL 与密钥同目录；缺省 `<workspace>/.omniharness/receipts`）。 */
  readonly dir?: string | undefined;
  /** 直接指定回执 JSONL 路径（优先于 `dir`）。 */
  readonly path?: string | undefined;
  /** 直接指定签名私钥路径（缺省 `<回执文件>.key.pem`）。 */
  readonly keyPath?: string | undefined;
}
