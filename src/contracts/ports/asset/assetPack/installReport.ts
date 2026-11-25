import type { PackPublisher } from "./packPublisher.ts";

/** 安装报告（成功与失败同一形状：失败时 `ok:false` + 可读原因，绝不抛裸栈）。 */
export interface InstallReport {
  /** 是否装机成功。 */
  readonly ok: boolean;
  /** 已安装资产名（失败时为空数组——整包原子）。 */
  readonly installed: readonly string[];
  /** 发布者（验签通过或非严格档解析出时给出）。 */
  readonly publisher?: PackPublisher | undefined;
  /** 包装入的台账序号（成功且台账可用时给出）。 */
  readonly ledgerSeq?: number | undefined;
  /** 是否装入了未签名包（仅非严格档可能为 true；如实申报，不假装签过名）。 */
  readonly unsigned?: boolean | undefined;
  /** 拒装原因（`ok:false` 时必有，可行动）。 */
  readonly rejectedReason?: string | undefined;
}
