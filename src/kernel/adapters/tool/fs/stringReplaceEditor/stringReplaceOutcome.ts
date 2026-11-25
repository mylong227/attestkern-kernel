import type { MatchKind } from "./matchKind.ts";

/** 替换结果。 */
export interface StringReplaceOutcome {
  /** 是否成功。 */
  readonly ok: boolean;
  /** 替换后的完整内容（成功时提供）。 */
  readonly content?: string | undefined;
  /** 实际替换处数（成功时提供）。 */
  readonly replacements?: number | undefined;
  /** 命中所用的匹配级别（成功时提供，便于回报与诊断）。 */
  readonly matchKind?: MatchKind | undefined;
  /** 首次替换所在的 1-based 行号（成功时提供，便于工具回报与模型定位）。 */
  readonly line?: number | undefined;
  /** 失败原因（失败时提供）。 */
  readonly error?: string | undefined;
}
