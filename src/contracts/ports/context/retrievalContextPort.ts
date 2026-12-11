import type { RetrievalSnippet } from "./retrievalContextPort/retrievalSnippet.ts";

/**
 * 检索供给事件标记（**单一来源**）。
 *
 * 供给审计以此前缀开头的 system 消息写回事件日志；投影侧（`ContextAssembler`）据此识别
 * 「内部记账、不进模型」——与 `COMPACTION_MARKER` 同型纪律。住在 contracts 是因为写入方
 * （kernel/context）与剔除方（contextAssembler / workbench 投影）分属两层。
 */
export const RETRIEVAL_SUPPLY_MARKER = 'ATTESTKERN_RETRIEVAL_V1';
export type { RetrievalContextPolicy } from "./retrievalContextPort/retrievalContextPolicy.ts";
export type { RetrievalContextRequest } from "./retrievalContextPort/retrievalContextRequest.ts";
export type { RetrievalSnippet } from "./retrievalContextPort/retrievalSnippet.ts";

import type { RetrievalContextRequest } from "./retrievalContextPort/retrievalContextRequest.ts";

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
