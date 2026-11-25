import type { PackCapability } from "../packStaticScanner.ts";
import type { PackGradeObserver } from "./packGradeObserver.ts";
import type { SandboxLegVerdict } from "./sandboxLegVerdict.ts";

/** 分级输入。 */
export interface PackGradeInput {
  /** 包内文件（相对路径 → 文本）。 */
  readonly files: ReadonlyMap<string, string>;
  /** 包**声明**的能力（清单里的 permissions；缺省 = 未声明任何能力）。 */
  readonly declared: readonly PackCapability[];
  /** 沙箱腿结论（缺省 ⇒ 视为未跑通，进而 C——fail-closed）。 */
  readonly sandbox: SandboxLegVerdict;
  /** 观测回调（缺省写共享 logger）。 */
  readonly observer?: PackGradeObserver | undefined;
}
