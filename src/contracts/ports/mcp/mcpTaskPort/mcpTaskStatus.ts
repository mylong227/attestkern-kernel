
/**
 * MCP Tasks 扩展（`io.modelcontextprotocol/tasks`）的最小端口。
 *
 * 服务端只负责协议形状（`resultType:"task"` / `tasks/get` / `tasks/update` / `tasks/cancel`）；
 * 长任务的真实执行、持久化、恢复由宿主实现本端口。
 */

/** 任务状态（草案 lifecycle）。 */
export type McpTaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';
