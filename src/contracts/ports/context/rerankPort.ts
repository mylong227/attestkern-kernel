import type { RetrievalHit } from '../retrieval/retrievalHit.ts';
import type { RerankRequest } from "./rerankPort/rerankRequest.ts";
export type { RerankRequest } from "./rerankPort/rerankRequest.ts";

export interface RerankPort {
  /** 端口名（诊断呈现用）。 */
  readonly name: string;
  /**
   * 精排一次候选。
   * @param request 精排请求。
   * @returns 精排后的命中（保序保集；失败回退原序）。
   */
  rerank(request: RerankRequest): Promise<readonly RetrievalHit[]>;
}
