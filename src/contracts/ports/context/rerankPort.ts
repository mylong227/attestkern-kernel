import type { RetrievalHit } from '../retrieval/retrievalHit.ts';

/**
 * 检索精排端口（M67）：对守卫后的候选做**语义精排**（cross-encoder 式），提升 top-k 精度。
 *
 * 契约（实现必须遵守）：
 * - **保序保集**：返回的 hit 对象必须是入参中的原对象（不重写 doc），可重排、可裁剪，
 *   不得新增入参之外的文档；
 * - **fail-closed**：任何异常/空结果回退入参原序（调用方无需 try/catch）；
 * - 缺省 off（`retrievalContext.rerank` 配置）；预算降档时调用方跳过精排（M63 阶梯联动）；
 * - 诚实边界：候选正文内的注入文本可操纵序号判定——覆盖校验兜底回退原序，属
 *   LLM-as-judge 方案固有边界（缓解：候选文本 400 字截断降低攻击面）。
 */
export interface RerankRequest {
  /** 查询（已改写后的有效查询）。 */
  readonly query: string;
  /** 候选命中（守卫后、精排前；得分序）。 */
  readonly hits: readonly RetrievalHit[];
}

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
