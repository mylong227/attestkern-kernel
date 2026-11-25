import type { ShellAtom } from "./shellAtom.ts";

/** 无损词法词元：一串原子（相邻原子来自不同引用模式时保持分段）。 */
export interface ShellWord {
  /** 该词元的原子序列（顺序即原文字面顺序）。 */
  readonly atoms: readonly ShellAtom[];
}
