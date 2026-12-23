import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { RepoMapInjectorPort } from '../../contracts/ports/context/repoMapInjectorPort.ts';
import type { RepoMapContextOptions } from '../../contracts/ports/context/repoMapContextOptions.ts';
import { log } from '../util/api/logging.ts';
import { TaskQueryDeriver } from '../../foundation/taskQueryDeriver.ts';

/** 自动降档时的载荷形态：只保留 Top-1 的完整符号大纲。 */
const DEGRADE_PAYLOAD_SHAPE = 'degrade' as const;
// 阶段4-d-3-c（ADR-007 第 2 类）：装配项契约归 contracts 真源；旧路径已物理迁移，
// 本文件保留 re-export 兼容外部/测试路径（阶段5退役）。
export type { RepoMapInjectorOptions } from '../../contracts/ports/context/repoMapInjectorFactoryPort/repoMapInjectorOptions.ts';

import type { RepoMapInjectorOptions } from '../../contracts/ports/context/repoMapInjectorFactoryPort/repoMapInjectorOptions.ts';

/**
 * repo-map 注入器：从事件流推导任务文本，按任务形状闸决定是否构建，并处理混合检索/降档。
 *
 * 从 `StepContextBuilder` 抽出后，上下文组装器只负责「消息投影 + 压缩 + 尾部拼接」，
 * repo-map 的查询推导、降档与失败回退不再混在同一条主流程里。
 * 阶段4-d-3-c：实现 `RepoMapInjectorPort`，由组合根工厂装配——core 不再现场 `new` 本类。
 */
export class RepoMapInjector implements RepoMapInjectorPort {
  public readonly name = 'repo-map-injector';

  /**
   * @param options repo-map 引擎、工作区与可选检索/降档端口。
   * @param cachePolicy 当前 Runtime 的只读复核间隔与嵌入批量。
   */
  public constructor(
    private readonly options: RepoMapInjectorOptions,
    private readonly cachePolicy?: Pick<RepoMapContextOptions, 'repoMapTtlMs' | 'embedBatch'>,
  ) {}

  /**
   * 构建本轮 repo-map 上下文。
   * @param events 会话事件流（推导查询文本）。
   * @param query 预派生查询（可选）：调用方已用共享派生器算过时直传（单遍合并，M60 批次收口）；
   *   缺省由本类从 events 派生（口径不变）。
   * @returns repo-map 文本；未启用/无查询/任务形状不匹配/失败时为 null。
   */
  public async build(events: readonly SessionEvent[], query?: string): Promise<string | null> {
    if (this.options.workspaceRoot === undefined || this.options.enabled === false) {
      return null;
    }
    const derived = query ?? RepoMapInjector.deriveQueryText(events);
    if (derived === '' || !RepoMapInjector.shouldBuild(derived)) {
      return null;
    }
    return this.contextOf(derived);
  }

  /**
   * 从事件日志推导 repo-map 查询文本：最近最多 3 条**真实** user 消息。
   *
   * M60 起委托 {@link TaskQueryDeriver}（共享单一真源）：同一回合内 repo-map、工具暴露
   * 与检索供给看到**同一个**查询口径。
   * @param events 会话事件日志（倒序扫描）。
   * @returns 按时间正序拼接的查询文本；无 user 文本时为空串。
   */
  public static deriveQueryText(events: readonly SessionEvent[]): string {
    return TaskQueryDeriver.derive(events);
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
        reason: `软预算已越阈（budgetDegrade.shouldDegrade=true）`,
        effect: `纯 BM25（忽略 embedding）+ 关重排 + 收缩大纲档位（payloadShape=${String(DEGRADE_PAYLOAD_SHAPE)}）`,
        queryChars: query.length,
      });
      return engine.getRepoMapContext(root, query, {
        ...this.cachePolicy,
        rerank: false,
        payloadShape: DEGRADE_PAYLOAD_SHAPE,
      });
    }
    if (this.options.embedding !== undefined) {
      try {
        return await engine.getHybridRepoMapContext(root, query, this.options.embedding, this.cachePolicy);
      } catch {
        // 混合检索异常 → 回落纯 BM25（引擎自身已 fail-closed，双保险）。
        return engine.getRepoMapContext(root, query, this.cachePolicy);
      }
    }
    return engine.getRepoMapContext(root, query, this.cachePolicy);
  }
}
