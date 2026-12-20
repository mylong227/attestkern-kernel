import { RETRIEVAL_SUPPLY_MARKER } from '../../contracts/ports/context/retrievalContextPort.ts';
import type { RetrievalSnippet } from '../../contracts/ports/context/retrievalContextPort.ts';
import type { RetrievalSupplyReport } from '../../contracts/ports/context/retrievalContextSupplyFactoryPort/retrievalSupplyReport.ts';
import { HarnessTexts } from './harnessTexts/harnessTexts.ts';

/**
 * 检索供给的**纯展示格式化**（阶段4-d-3，ADR-007 第 2 类勘验修正）。
 *
 * 两个静态方法原先挂在实现类 `RetrievalContextSupply` 上，core 为调用它们而保留
 * context 实现依赖。归位落点的勘验结论：不进 foundation——`encodeReport` 依赖
 * contracts 常量 `RETRIEVAL_SUPPLY_MARKER`（foundation 禁止运行时 import contracts），
 * `renderTail` 依赖 `HarnessTexts`（文案目录首次读盘）；也不进 contracts——
 * renderTail 的文案依赖不可上移。归 `kernel/util`（core 既有依赖层）。
 *
 * 纯展示职责：编码/渲染不产生检索行为，输出逐字节与原实现一致（行为等价护栏）。
 */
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
