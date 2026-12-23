import { RETRIEVAL_SUPPLY_MARKER } from '../../../contracts/ports/context/retrievalContextPort.ts';
import type { RetrievalSnippet } from '../../../contracts/ports/context/retrievalContextPort.ts';
import type { RetrievalSupplyReport } from '../../../contracts/ports/context/retrievalContextSupplyFactoryPort/retrievalSupplyReport.ts';
import { HarnessTexts } from '../harnessTexts/harnessTexts.ts';

/** 只负责回合检索报告的事件编码和提示渲染。 */
export class RetrievalSupplyFormat {
  // 私有构造器：纯静态类禁止实例化（同 HarnessTexts 纪律）。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 供给报告编码为审计事件正文（`MARKER + 空格 + JSON`；投影侧按标记剔除）。
   * @param report 供给报告。
   * @returns 事件日志正文。
   */
  public static encodeReport(report: RetrievalSupplyReport): string {
    return `${RETRIEVAL_SUPPLY_MARKER} ${JSON.stringify(report)}`;
  }

  /**
   * 片段渲染为尾消息文本（`StepContextBuilder` 并入唯一 system 尾消息用）。
   *
   * 多行片段压成单行（尾消息是给模型的回忆参考，不是原文重放）；空集返回 null
   * （调用方据此跳过注入，前缀字节不变）。
   * @param snippets 供给片段（得分序）。
   * @returns 尾消息文本；无片段时为 null。
   */
  public static renderTail(snippets: readonly RetrievalSnippet[]): string | null {
    if (snippets.length === 0) {
      return null;
    }
    const lines = snippets.map(
      (snippet) => `- (${snippet.score.toFixed(3)}) ${snippet.text.replace(/\s+/gu, ' ').trim()}`,
    );
    return [HarnessTexts.runtime('retrievalSupplyHeader'), ...lines].join('\n');
  }
}
