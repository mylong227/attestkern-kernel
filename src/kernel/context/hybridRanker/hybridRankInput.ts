import type { IndexedCorpus } from "../contextEngine.ts";
import type { RecallKnobs } from "../recallKnobs.ts";
import { type RecallHit } from "../semanticIndex.ts";

/** 融合输入（各路命中已就绪）。 */
export interface HybridRankInput {
  /** workspace 根路径（供图信号按 root 取缓存）。 */
  readonly root: string;
  /** 已索引语料（用于符号/文件 id 反查）。 */
  readonly corpus: IndexedCorpus;
  /** 已解析旋钮。 */
  readonly knobs: RecallKnobs;
  /** BM25 符号路命中 id（形如 `sym:<i>`）。 */
  readonly bm25SymIds: readonly string[];
  /** BM25 文件路命中 id（形如 `file:<rel>`）。 */
  readonly bm25FileIds: readonly string[];
  /** 语义路命中（含 `sym:`/`file:`/`chunk:` 三类 id）。 */
  readonly semanticHits: readonly RecallHit[];
}
