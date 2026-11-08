/** 单节点实时状态值表（唯一来源）。 */
export const GRAPH_NODE_STATUSES = ['pending', 'running', 'done', 'failed', 'skipped'] as const;

/** 单节点实时状态（供 Web 编排视图与 graph.progress 通知）。 */
export type GraphNodeStatus = (typeof GRAPH_NODE_STATUSES)[number];
