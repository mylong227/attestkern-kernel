import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { EmbeddingPort } from '../../contracts/ports/model/embedding.ts';
import type { BudgetDegradeSignal } from '../../contracts/ports/model/budgetDegrade.ts';
import type { RepoMapContextEnginePort } from '../../contracts/ports/context/repoMapContextEnginePort.ts';
import { log } from '../util/logger.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 自动降档时的载荷形态：只保留 Top-1 的完整符号大纲。 */
const DEGRADE_PAYLOAD_SHAPE = 'degrade' as const;

/** repo-map 注入器装配项。 */
export interface RepoMapInjectorOptions {
  /** 工作区根（缺省不注入）。 */
  readonly workspaceRoot?: string | undefined;
  /** 是否启用（缺省 true；显式 false 关闭）。 */
  readonly enabled?: boolean | undefined;
  /** repo-map 上下文引擎（组合根注入的单例）。 */
  readonly engine: RepoMapContextEnginePort;
  /** 语义嵌入端口（可选）：非空走「BM25 ∪ 语义 RRF」混合路径。 */
  readonly embedding?: EmbeddingPort | undefined;
  /** 预算降档信号（可选）：软阈值越过后强制纯 BM25 + 收缩大纲。 */
  readonly budgetDegrade?: BudgetDegradeSignal | undefined;
}

/**
 * repo-map 注入器：从事件流推导任务文本，按任务形状闸决定是否构建，并处理混合检索/降档。
 *
 * 从 `StepContextBuilder` 抽出后，上下文组装器只负责「消息投影 + 压缩 + 尾部拼接」，
 * repo-map 的查询推导、降档与失败回退不再混在同一条主流程里。
 */
export class RepoMapInjector {
  /** 装配项。 */
  private readonly options: RepoMapInjectorOptions;

  /**
   * @param options repo-map 引擎、工作区与可选检索/降档端口。
   */
  public constructor(options: RepoMapInjectorOptions) {
    this.options = options;
  }

  /**
   * 构建本轮 repo-map 上下文。
   * @param events 会话事件流（推导查询文本）。
   * @returns repo-map 文本；未启用/无查询/任务形状不匹配/失败时为 null。
   */
  public async build(events: readonly SessionEvent[]): Promise<string | null> {
    if (this.options.workspaceRoot === undefined || this.options.enabled === false) {
      return null;
    }
    const query = RepoMapInjector.deriveQueryText(events);
    if (query === '' || !RepoMapInjector.shouldBuild(query)) {
      return null;
    }
    return this.contextOf(query);
  }

  /**
   * 从事件日志推导 repo-map 查询文本：最近最多 3 条**真实** user 消息。
   * @param events 会话事件日志（倒序扫描）。
   * @returns 按时间正序拼接的查询文本；无 user 文本时为空串。
   */
  public static deriveQueryText(events: readonly SessionEvent[]): string {
    const texts: string[] = [];
    for (let i = events.length - 1; i >= 0 && texts.length < 3; i--) {
      const event = events[i];
      if (event === undefined || event.type !== 'user') {
        continue;
      }
      const payload = event.payload as { content?: string; synthetic?: boolean };
      // harness 注入的 nudge 不是用户意图：算进任务文本会让工具表 / repo-map 中途漂移。
      if (payload.synthetic === true) {
        continue;
      }
      const content = payload.content;
      if (content !== undefined && content.trim() !== '') {
        texts.push(content.trim());
      }
    }
    return texts.reverse().join('\n');
  }

  /**
   * repo-map 的**任务形状闸**：纯创作/视觉任务不注入代码大纲。
   *
   * 判据刻意保守：只有「视觉/创作动词」**且**「没有任何代码信号」时才跳过。
   * @param query 任务文本（最近至多 3 条真实 user 消息拼接）。
   * @returns 是否构建 repo-map。
   */
  public static shouldBuild(query: string): boolean {
    const text = query
      .toLowerCase()
      .replace(/(?:不需要|无需|不要|不用|禁止)[^。；，,\n]{0,8}测试/gu, '');
    const visual = /画|绘制|插画|海报|动画|logo|配色|排版|壁纸/u.test(text);
    if (!visual) return true;
    const code =
      /代码|函数|模块|接口|实现|修复|测试|编译|报错|重构|依赖|版本|组件|路由|样式|脚本|命令|配置|调试|逻辑|数据/u.test(
        text,
      ) ||
      /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|rb|php|cs|cpp|c|h|md|json|css|scss|html|vue|svelte)\b/u.test(
        text,
      ) ||
      /[/\\]/u.test(text);
    return code;
  }

  /**
   * 推导并产出 repo-map 上下文（混合检索 / 降档 / 纯 BM25）。
   * @param query 非空查询文本。
   * @returns repo-map 上下文片段；不可用时为 null。
   */
  private async contextOf(query: string): Promise<string | null> {
    const root = this.options.workspaceRoot!;
    const engine = this.options.engine;
    if (this.options.budgetDegrade?.shouldDegrade === true) {
      log.info('context.repomap.degrade', {
        reason: KernelTexts.get('repoMapInjector.contextOf.reason.1'),
        effect: KernelTexts.get('repoMapInjector.contextOf.text.1', { arg0: String(DEGRADE_PAYLOAD_SHAPE) }),
        queryChars: query.length,
      });
      return engine.getRepoMapContext(root, query, {
        rerank: false,
        payloadShape: DEGRADE_PAYLOAD_SHAPE,
      });
    }
    if (this.options.embedding !== undefined) {
      try {
        return await engine.getHybridRepoMapContext(root, query, this.options.embedding);
      } catch {
        // 混合检索异常 → 回落纯 BM25（引擎自身已 fail-closed，双保险）。
        return engine.getRepoMapContext(root, query);
      }
    }
    return engine.getRepoMapContext(root, query);
  }
}
