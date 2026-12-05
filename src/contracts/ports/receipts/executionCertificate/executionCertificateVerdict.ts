import type { ExecutionCertificateProblem } from "./executionCertificateProblem.ts";

/** 证书复核结论。 */
export interface ExecutionCertificateVerdict {
  readonly ok: boolean;
  /**
   * 签名是否**真的被检查过**（有签名且信任根含对应 kid）。
   *
   * 未签名证书 / 复核方没给信任根时恒 false：`ok` 只表示结构自洽，消费者不得把它
   * 读成「来源已证明」（与包级 verdict 的 `signatureChecked` 同口径）。
   */
  readonly signatureChecked: boolean;
  readonly problems: readonly ExecutionCertificateProblem[];
}
