import type { Spectrum } from "../../../contracts/ports/util/spectrum.ts";
import { Bm25Index } from "../../search/bm25Index.ts";
import { type CodeGraph } from "../codeGraphIndex.ts";
import { type SymbolNode } from "../repoMap/repoMap.ts";
import type { FileRecord } from "./fileRecord.ts";

/** 已索引语料。 */
export interface IndexedCorpus {
  readonly root: string;
  /** 索引时是否启用词形归并；查询侧据此同步选择分词器（两侧须一致）。 */
  readonly morph: boolean;
  readonly symbols: readonly SymbolNode[];
  readonly files: readonly FileRecord[];
  readonly symbolIndex: Bm25Index;
  readonly fileIndex: Bm25Index;
  /** 每个符号的本征频谱（燧-3 频域召回），与 symbols 按索引一一对应。 */
  readonly symbolSpectra: readonly Spectrum[];
  /** 代码拓扑图（HippoRAG 式图检索，跨文件引用边），用于突破纯词法召回天花板。 */
  readonly codeGraph: CodeGraph;
  /** 原始文件内容（rel → text），供 baseline 计算整文件 token。 */
  readonly fileText: ReadonlyMap<string, string>;
  /**
   * 语料遍历是否**因上限被截断**（文件数 / 总字节闸）。调用方须如实转达，
   * 否则「地图只覆盖了前 N 个文件」会被误当成「这就是全部」。
   */
  readonly truncated: boolean;
  /** 因单文件超过 {@link ContextEngine.MAX_FILE_BYTES} 而未纳入符号地图的文件数（如实回报）。 */
  readonly skippedLargeFiles: number;
}
