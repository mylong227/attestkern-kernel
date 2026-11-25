import type { CodeGraph } from "../codeGraphIndex.ts";

/** 图信号产物：稀疏图 + 归一化文件中心性。 */
export interface GraphSignal {
  /** 稀疏化后的邻接表（节点数 = 符号数）。 */
  readonly graph: CodeGraph;
  /** 边总数（用于诚实报告图密度）。 */
  readonly edgeCount: number;
  /** 文件相对路径 → 归一化 PageRank 中心性 [0,1]。 */
  readonly fileCentrality: ReadonlyMap<string, number>;
}
