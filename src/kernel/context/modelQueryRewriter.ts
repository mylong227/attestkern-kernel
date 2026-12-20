import type {
  QueryRewriteRequest,
  QueryRewriteResult,
  QueryRewriterPort,
} from '../../contracts/ports/context/queryRewriterPort.ts';
import type { ModelPort } from '../../contracts/ports/model/modelPort.ts';
import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';
import { TaskQueryDeriver } from '../../foundation/taskQueryDeriver.ts';

/**
 * 模型查询改写器（M66）：经 `ModelPort` 把「最近对话 + 当前查询」重写为**自足检索查询**
 * （多轮会话的指代/省略修正）。
 *
 * fail-closed 契约：模型异常 / 空结果 / 空白输出一律回退原查询（`source: 'skipped'`），
 * 绝不抛错上抛——改写是检索质量的增强项，不得成为检索的故障源。缺省 off
 * （`retrievalContext.rewriter` 配置开启）；质量对照经 LongMemEval 注入模式
 * （`scoreInjection` 的 rewriter 参数）在真实模型部署时回填。
 */
export class ModelQueryRewriter implements QueryRewriterPort {
  public readonly name = 'model-query-rewriter';

  /** 模型端口（构造注入）。 */
  private readonly model: ModelPort;

  /**
   * @param model 模型端口（与主循环同一实例；路由/预算装饰器自然生效）。
   */
  public constructor(model: ModelPort) {
    this.model = model;
  }

  /**
   * 改写一次查询（fail-closed：任何异常回退原查询）。
   * @param request 改写请求（当前查询 + 会话事件）。
   * @returns 改写结论（query 恒非空）。
   */
  public async rewrite(request: QueryRewriteRequest): Promise<QueryRewriteResult> {
    try {
      // 上文口径与检索派生一致（最近 ≤3 条真实 user 消息），保证改写器看到的会话
      // 与 repo-map/供给同一视角。
      const conversation = TaskQueryDeriver.derive(request.events);
      const prompt = HarnessTexts.runtime('queryRewritePrompt', {
        conversation,
        query: request.query,
      });
      const output = await this.model.generate({
        messages: [{ role: 'user', content: prompt }],
        tools: [],
      });
      const rewritten = output.text?.trim();
      if (rewritten === undefined || rewritten === '') {
        return { query: request.query, source: 'skipped' };
      }
      return { query: rewritten, source: 'model' };
    } catch {
      return { query: request.query, source: 'skipped' };
    }
  }
}
