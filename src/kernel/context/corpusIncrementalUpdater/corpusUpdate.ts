import type { IndexedCorpus } from "../contextEngine.ts";
import type { CorpusFileArtifact } from "../corpusFileArtifact.ts";

/** 一次增量更新的产出。 */
export interface CorpusUpdate {
  /** 新语料；**内容与文件集都没变时就是 `previous` 本身**（保持对象身份 ⇒ 下游缓存不必要地失效）。 */
  readonly corpus: IndexedCorpus;
  /** 更新后的产物表（供下一次增量复用）。 */
  readonly artifacts: ReadonlyMap<string, CorpusFileArtifact>;
  /** 本次真正重新解析的文件数（0 = 文件集与内容都没变）。 */
  readonly reparsed: number;
}
