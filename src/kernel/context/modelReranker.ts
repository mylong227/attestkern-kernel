import type { RerankPort, RerankRequest } from '../../contracts/ports/context/rerankPort.ts';
import type { RetrievalHit } from '../../contracts/ports/retrieval/retrievalHit.ts';
import type { ModelPort } from '../../contracts/ports/model/modelPort.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';
import { KernelTexts } from '../util/kernelTexts.ts';
import { log } from '../util/logger.ts';

/** 精排输入的候选文本上限（每条；超长截断——精排只需相关性信号，不需全文）。 */
const MAX_SNIPPET_CHARS = 400;

/**
 * 模型精排器（M67）：经 `ModelPort` 对候选做 **LLM-as-judge 式语义精排**——
 * 给定查询与编号候选，要求模型输出「最相关 → 最无关」的 id 序列，按序重排。
 *
 * 与 cross-encoder 的关系：真正的 cross-encoder 是打分模型（需要推理支持）；
 * 本适配器用生成式模型做**序数判定**，是零新增依赖的可插拔替代（off 缺省）；
 * 质量对照经 LongMemEval 注入模式回填。
 *
 * fail-closed 契约：模型异常 / 输出不可解析 / 覆盖不全一律回退原序，绝不抛错上抛。
 */
export class ModelReranker implements RerankPort {
  public readonly name = 'model-reranker';

  /** 模型端口（构造注入）。 */
  private readonly model: ModelPort;

  /**
   * @param model 模型端口（与主循环同一实例）。
   */
  public constructor(model: ModelPort) {
    this.model = model;
  }

  /**
   * 精排一次候选（fail-closed：任何异常回退原序）。
   * @param request 精排请求。
   * @returns 精排后的命中（保序保集；失败回退原序）。
   */
  public async rerank(request: RerankRequest): Promise<readonly RetrievalHit[]> {
    if (request.hits.length <= 1) {
      return request.hits;
    }
    try {
      const numbered = request.hits.map((hit, index) => {
        const snippet = hit.doc.text.replace(/\s+/gu, ' ').trim().slice(0, MAX_SNIPPET_CHARS);
        return `${index + 1}. ${snippet}`;
      });
      const prompt = HarnessTexts.runtime('rerankPrompt', {
        query: request.query,
        candidates: numbered.join('\n'),
      });
      const output = await this.model.generate({
        messages: [{ role: 'user', content: prompt }],
        tools: [],
      });
      const order = ModelReranker.parseOrder(output.text ?? '', request.hits.length);
      if (order === null) {
        return request.hits; // 输出不可解析 → 回退原序（fail-closed）
      }
      return order.map((index) => request.hits[index]).filter((hit) => hit !== undefined);
    } catch (error) {
      log.warn('context.rerank.fail', {
        reason: KernelTexts.get('modelReranker.rerank.warn.1'),
        detail: error instanceof Error ? error.message : String(error),
      });
      return request.hits;
    }
  }

  /**
   * 解析模型输出的 id 序列（「3 1 2」/「3, 1, 2」/「1. 3 2. 1」均容错）。
   * @param text 模型输出文本。
   * @param candidateCount 候选数（序号合法域）。
   * @returns 按「最相关 → 最无关」排序的 0-based 下标；覆盖不全/越界/重复时 null（回退原序）。
   */
  private static parseOrder(text: string, candidateCount: number): readonly number[] | null {
    const numbers = [...text.matchAll(/\d+/gu)]
      .map((match) => Number(match[0]))
      .filter((n) => n >= 1 && n <= candidateCount);
    const seen = new Set<number>();
    const order: number[] = [];
    for (const n of numbers) {
      const index = n - 1;
      if (seen.has(index)) {
        continue;
      }
      seen.add(index);
      order.push(index);
    }
    return order.length === candidateCount ? order : null;
  }
}
