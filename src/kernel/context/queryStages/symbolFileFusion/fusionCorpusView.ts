import { type CodeGraph } from "../../codeGraphIndex.ts";
import type { SymbolNode } from "../../repoMap/repoMap.ts";

/** 融合阶段所需的语料切片（结构化子集）。 */
export interface FusionCorpusView {
  /** 代码拓扑图（HippoRAG 式图检索，跨文件引用边）。 */
  readonly codeGraph: CodeGraph;
  /** 符号全集（与扩散分数按索引一一对应）。 */
  readonly symbols: readonly SymbolNode[];
  /** 文件记录（按 id 索引；此处只需 rel）。 */
  readonly files: readonly { readonly rel: string }[];
  /** 原始文件内容（rel → text），层化图构建用。 */
  readonly fileText: ReadonlyMap<string, string>;
}
