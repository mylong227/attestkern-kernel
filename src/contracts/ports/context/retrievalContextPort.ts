import type { SessionEvent } from '../runtime/event.ts';
import type { SourceCapability } from '../security/capflow.ts';

/**
 * 检索供给事件标记（**单一来源**）。
 *
 * 供给审计以此前缀开头的 system 消息写回事件日志；投影侧（`ContextAssembler`）据此识别
 * 「内部记账、不进模型」——与 `COMPACTION_MARKER` 同型纪律。住在 contracts 是因为写入方
 * （kernel/context）与剔除方（contextAssembler / workbench 投影）分属两层。
 */
export const RETRIEVAL_SUPPLY_MARKER = 'OMNI_RETRIEVAL_V1';

/** 一条检索供给片段（注入上下文前已完成来源标记与注入扫描）。 */
export interface RetrievalSnippet {
  /** 来源文档 id（`RetrievalDoc.id` = 源事件 id，审计可回溯）。 */
  readonly sourceDocId: string;
  /** 后端排序得分（原样透传，不重排）。 */
  readonly score: number;
  /** 片段文本（后端已裁剪）。 */
  readonly text: string;
  /**
   * 来源能力（沿用 M59 `SourceCapability` 语义）。
   * 检索片段在**本轮工具执行前**就进入注意力 ⇒ M68 起一律 `injected-untrusted`
   * （独立授能力——CapFlow 策略可对「注入面 × mutating sink」结构化裁决）。
   */
  readonly sourceCapability: SourceCapability;
}

/** 供给策略（声明式数据；出厂缺省 `defaults/kernel/retrieval-context.json`）。 */
export interface RetrievalContextPolicy {
  /** off = 完全关闭（缺省，零行为变更）；bm25 = 会话历史检索供给（BM25 后端）。 */
  readonly mode: 'off' | 'bm25';
  /** 单步最多注入条数（硬顶；预算降档时减半）。 */
  readonly maxSnippets: number;
  /** 注入 token 上界（共享 TokenEstimator 口径估算）。 */
  readonly maxTokens: number;
  /** 查询改写器（M66）：off = 不改写（缺省）；model = ModelPort 语义改写。 */
  readonly rewriter: 'off' | 'model';
  /** 检索精排器（M67）：off = 不精排（缺省）；model = ModelPort 语义精排（降档跳过）。 */
  readonly rerank: 'off' | 'model';
}

/** 一次供给请求。 */
export interface RetrievalContextRequest {
  /** 会话事件日志（查询派生输入；只读，实现不得改写）。 */
  readonly events: readonly SessionEvent[];
  /**
   * 预派生查询（可选）：调用方已用同一派生器算过（与 repo-map/工具暴露共享单次扫描）
   * 时直传，实现跳过重复派生；缺省由实现从 events 派生（口径不变）。
   */
  readonly query?: string | undefined;
}

/**
 * 检索供给端口：每步上下文组装时按预算提供会话历史检索片段（推入式）。
 *
 * 与拉取式（`memory_search` / `RetrievalPort.search`）的分工：拉取式由模型主动调用；
 * 本端口由内核在每步组装时自动供给——长会话里模型「忘了早前结论」时无需先想起去搜。
 * 注入只进**唯一 system 尾消息**（前缀缓存不变量，见 `StepContextBuilder.appendDynamicTail`）。
 *
 * 实现纪律：确定性（同输入同输出）；失败降档返回空数组并留诊断，绝不抛错上抛；
 * 注入内容默认按不可信来源处理（M59 CapFlow 语义 + M40 注入守卫扫描）。
 */
export interface RetrievalContextPort {
  /** 端口名（诊断呈现用）。 */
  readonly name: string;
  /**
   * 供给一次检索片段。
   * @param request 供给请求（会话事件日志）。
   * @returns 按预算裁剪后的片段（off / 无查询 / 无命中 / 失败时为空数组）。
   */
  supply(request: RetrievalContextRequest): Promise<readonly RetrievalSnippet[]>;
}
