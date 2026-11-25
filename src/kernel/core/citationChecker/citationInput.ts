import type { CitationSuccess } from "./citationSuccess.ts";

/** 引用检查输入。 */
export interface CitationInput {
  /** 收尾文本：模型对外结论（`undefined` / 空白表示本回合未产文本）。 */
  readonly finalText: string | undefined;
  /** 本回合成功的工具结果（调用方按 `ok === true` 且能配对到具名调用筛出）。 */
  readonly successes: readonly CitationSuccess[];
  /**
   * 本回合工作区是否发生了可精确记账的变更（`TurnDiffTracker.changedCount > 0`）。
   *
   * 补的是「经 `shell` 落盘（`sed -i` / `git apply`）」这条路径：文件写类名单看不到它，
   * 但 turnDiff 能看到结果。只在本回合有成功工具时参与触发，避免无关变更误伤纯问答。
   */
  readonly workspaceChanged?: boolean | undefined;
}
