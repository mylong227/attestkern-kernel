import type { SessionEvent } from '../../runtime/event/sessionEvent.ts';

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
