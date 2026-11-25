import type { ProvenanceAsset } from "./provenanceAsset.ts";
import type { ProvenanceProblemCode } from "./provenanceProblemCode.ts";

/** 复核结论。 */
export interface ProvenanceVerification {
  /**
   * 证书是否合格（可被接受为**来源证明**）：链完整 + 每条证据可重算 + 签名锚定到信任根。
   *
   * 2026-11-07 审计 P1-15：无签名 / 无信任根的证书此前 `ok:true`——一份任何人都能自造的
   * 自洽证书会被判「合格」。现在「没查签名」如实计入问题（`signature-unchecked`），
   * `ok` 不再成立；只想确认「链本身没断」的调用方可看 `codes` 是否只含未检查类问题。
   */
  readonly ok: boolean;
  /** 逐条问题（可读；`ok:true` 时为空）。 */
  readonly problems: readonly string[];
  /** 与 `problems` **一一对应**的可机读码（门禁/告警按码分流）。 */
  readonly codes: readonly ProvenanceProblemCode[];
  /** 逐资产复核结果（含 `unproven`，**不隐藏**）。 */
  readonly assets: readonly {
    readonly name: string;
    readonly origin: ProvenanceAsset['origin'];
    readonly recomputed: boolean;
  }[];
  /** 是否**真的**验了签名（无信任根时为 false——绝不把"没查"说成"查过"）。 */
  readonly signatureChecked: boolean;
}
