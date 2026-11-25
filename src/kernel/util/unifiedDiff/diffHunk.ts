import type { DiffOp } from "./diffOp.ts";

/** unified diff 的一个 hunk（行号 1-based）。 */
export interface DiffHunk {
  readonly beforeStart: number;
  readonly beforeCount: number;
  readonly afterStart: number;
  readonly afterCount: number;
  readonly ops: readonly DiffOp[];
}
