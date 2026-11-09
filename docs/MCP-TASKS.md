# MCP Tasks 扩展（`io.modelcontextprotocol/tasks`）

> **状态**：`@beta`，服务端**协议形状**已实现；任务执行由宿主 `McpTaskPort` 负责。
> **判据**：`tests/unit/mcpTasks.test.ts`。

## 1. 为什么需要

长任务（CI、批处理、人工审批、代码生成）不能一直阻塞 `tools/call`。MCP Tasks 让服务端返回
durable task handle，客户端轮询 `tasks/get`、用 `tasks/update` 回填输入、用 `tasks/cancel` 取消。

## 2. 端口

```ts
interface McpTaskPort {
  accepts(toolName: string): boolean;                 // 哪些工具异步
  create(request): Promise<McpTaskRecord>;            // 持久化 task handle
  get(taskId): Promise<McpTaskRecord | undefined>;
  update(taskId, inputResponses): Promise<McpTaskRecord | undefined>;
  cancel(taskId): Promise<McpTaskRecord | undefined>;
}

interface McpTaskRecord {
  taskId; status: 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';
  statusMessage?; ttlMs?; pollIntervalMs?;
  result?; error?; inputRequests?;
}

interface McpTaskCreateRequest {
  toolCallId; toolName; arguments;
  ctxIsolation?;                       // CTA 信封（与 _meta.ctxIsolation 同源）
}
```

## 3. 服务端行为

- 注入 `McpServerOptions.tasks` 后：
  - `tools/call` 对 `accepts(name)` 的工具**先过门禁**，再 `create()`，返回
    `{resultType:"task", taskId, status, ttlMs?, pollIntervalMs?}`；**不**同步执行工具；
  - 注册 `tasks/get` / `tasks/update` / `tasks/cancel`；
  - `server/discover` 的 `capabilities.extensions['io.modelcontextprotocol/tasks']` 出现。
- 未注入：`tasks/*` 不存在（`-32601`），`tools/call` 保持同步执行——能力诚实，不伪造。
- 客户端：`McpStatelessClient.getTask/updateTask/cancelTask`；`callTool` 收到
  `resultType:"task"` 时把句柄放进 `McpCallToolResult.task`（不再静默丢成空结果）。

## 4. 接线

- HTTP：`McpHttpAssembly.create(runtime, { tasks: port })`；`OmniKernel.create({ config: { mcpTasks: port } })`
  会自动注入到 `mcpServe`。
- stdio：`McpServeRunner` 的 `McpServeOptions.tasks`（仅内置 fallback 实现消费）。
- SDK 路径不支持 2026-07-28 Tasks；`McpServeRunner` 在注入 `tasks`（或 skills/cta/inputRequired）
  时**强制内置 v2**，不静默丢功能。

## 5. 诚实边界

- `McpTaskPort` 的持久化/崩溃恢复/幂等由宿主实现；内核只做协议形状与门禁前置。
- 没有把 `run_goal` / `run_workflow` 自动映射成 task；宿主可用 `mcpTasks` 适配器自行接入。
- 取消是协作式的；端口可以返回 `cancelled` 但后台工作未停，文档不承诺强杀。
