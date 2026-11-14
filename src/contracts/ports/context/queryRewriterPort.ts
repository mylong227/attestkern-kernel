import type { SessionEvent } from '../runtime/event.ts';

/**
 * 查询改写端口（M66）：把多轮会话中的「接着改」「刚才那个文件」类查询重写为
 * **自足检索查询**。
 *
 * 诚实边界（RESEARCH-2026-11G §3）：规则版指代回填与 `TaskQueryDeriver` 的
 * 「最近 ≤3 条 user 消息拼接」功能冗余，已裁撤——本端口的预期价值在**语义级**
 * 模型改写（`ModelQueryRewriter`），缺省 off；LongMemEval 注入模式对照结论
 * 留真实模型部署时回填。
 */
/** 一次改写请求。 */
export interface QueryRewriteRequest {
  /** 当前查询（最近真实 user 消息拼接，派生口径与 repo-map/工具暴露一致）。 */
  readonly query: string;
  /** 会话事件日志（供改写器取上文；只读）。 */
  readonly events: readonly SessionEvent[];
}

/** 一次改写结论。 */
export interface QueryRewriteResult {
  /** 改写后的查询（失败/跳过时 = 原查询——fail-closed 回退）。 */
  readonly query: string;
  /** 改写来源：model = 模型改写成功；skipped = 未改写（关/失败/空结果回退）。 */
  readonly source: 'model' | 'skipped';
}

/** 查询改写端口（可插拔；实现必须 fail-closed——任何异常回退原查询，绝不抛错上抛）。 */
export interface QueryRewriterPort {
  /** 端口名（诊断呈现用）。 */
  readonly name: string;
  /**
   * 改写一次查询。
   * @param request 改写请求。
   * @returns 改写结论（query 恒非空——回退保证）。
   */
  rewrite(request: QueryRewriteRequest): Promise<QueryRewriteResult>;
}
