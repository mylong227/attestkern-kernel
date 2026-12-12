import type { MatchKind } from "./matchKind.ts";

/**
 * 替换成功的结果。
 *
 * 成功路径恒带齐内容 / 处数 / 匹配级别 / 首行行号：编辑内核只有 `applyRanges` 一条成功出口，
 * 用判别联合把这一点钉在类型上，调用方不必再写 `?? 默认值` 这类永远走不到的分支。
 */
export interface StringReplaceSuccess {
  readonly ok: true;
  /** 替换后的完整内容。 */
  readonly content: string;
  /** 实际替换处数。 */
  readonly replacements: number;
  /** 命中所用的匹配级别（便于回报与诊断）。 */
  readonly matchKind: MatchKind;
  /** 首次替换所在的 1-based 行号（便于工具回报与模型定位）。 */
  readonly line: number;
  /**
   * 首次替换命中的**原文**片段（2026-12-12 CR4）。
   *
   * 模糊匹配（空白折叠/行号前缀剥离）时模型必须能核对「改的是不是这一段」——旧回报只有
   * 新片段预览与一句［空白折叠匹配］，改错位置（如把 `myfoo();` 里的 `foo();` 改掉）时
   * 模型无从发现。
   */
  readonly matched: string;
}
