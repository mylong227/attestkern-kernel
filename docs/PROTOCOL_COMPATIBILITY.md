# 协议兼容与运行证据

由 [protocolReport.ts](../scripts/protocolReport.ts) 从本地构建、实际测试与官方场景生成。重跑方法和范围见[实施记录](../history/P1_BATCH4_RESULTS.md)。

## 本次运行

- 基础提交 1a6f9221960ab996b695c592c2e3d7ae869c221e。包含该提交之后待提交的工作树改动，以输入与运行产物摘要区分。
- Node v24.22.1，npm/11.19.1，本机运行器 @modelcontextprotocol/conformance 0.2.0。本轮保留原计分项并纳入新增条件检查。
- 要求集 2026-07-28，SHA-256 ae2f4f6210fd729e2e318edd5bbfa31a43cee0bc608e48052fa26dbf1d939b57。
- 构建输入 SHA-256 7e4f130fded6e5c8a228130780cbce9f1c6bc079667fbc10a7a78800f65e326e，运行产物 SHA-256 783564449795805db8a12e0aba731931597a87336dc856374828a14c8297d4cb。
- 本地 mcpServe 开启，receipts 与 workbench 关闭。server/discover 能力键 completions、extensions、prompts、resources、tools。场景超时 30000 ms。官方 CLI 退出码 0，仓库基线核对通过。
- 运行器显式安装[内存样例](../scripts/conformanceHost.ts)，只授权这些测试工具。默认宿主仍按实际接入的端口声明能力，未注册测试工具。

## 逐方法兼容表

表中每行只对应指定方向、入口和后端条件。通过表示关联断言成立，拒绝类断言也可能通过。RPC 夹具不证明外部产品互通。未验证行不作成功统计。

| 协议 | 方向与传输 | 方法或事件 | 支持范围 | 开启条件或缺口 | 响应与拒绝 | 取消与结束 | 处理入口 | 实测 |
|---|---|---|---|---|---|---|---|---|
| MCP 2026-07-28 | 服务端 HTTP | server/discover | 已验证支持 | 内置宿主 | 版本及实际能力，版本错 -32022 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | tools/list | 已验证支持 | 内置工具集 | 工具描述列表，缺版本 -32602 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | tools/call | 条件支持 | 已注册且门禁允许 | 文本结果或 isError，未知工具 -32601 | 一次应答，不支持按客户端 ID 取消 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · 单次 HTTP 工具调用](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | notifications/cancelled | 明确不支持 | 单次 HTTP tools/call 的客户端 ID | 202，未取消业务调用 | 通知无应答，原调用只完成一次 | [处理器](../src/protocols/mcp/mcpHttpServer.ts) | [通过 · 单次 HTTP 工具调用](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | tools/call | 条件支持 | 注入输入处理器 | input_required 后携带状态继续，缺能力 -32021 | 每轮一次响应 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · m9-wiring-mcp-mrtr：](../tests/contract/mcpMrtrWiring.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | resources/list | 条件支持 | ResourcePort 已接入 | 资源描述列表，参数或元信息错误 -32602 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=true](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | resources/list | 明确不支持 | 未接入 ResourcePort | 发现中无此能力，-32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | resources/read | 条件支持 | ResourcePort 已接入 | URI 与文本内容，参数或元信息错误 -32602 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=true](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | resources/read | 明确不支持 | 未接入 ResourcePort | 发现中无此能力，-32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | resources/templates/list | 条件支持 | ResourcePort 已接入 | 模板列表，未提供模板可为空，参数或元信息错误 -32602 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=true](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | resources/templates/list | 明确不支持 | 未接入 ResourcePort | 发现中无此能力，-32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | prompts/list | 条件支持 | PromptPort 已接入 | 提示描述列表，参数或元信息错误 -32602 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=true](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | prompts/list | 明确不支持 | 未接入 PromptPort | 发现中无此能力，-32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | prompts/get | 条件支持 | PromptPort 已接入 | 文本消息，参数或元信息错误 -32602 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=true](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | prompts/get | 明确不支持 | 未接入 PromptPort | 发现中无此能力，-32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | skills/list | 明确不支持 | 默认无后端 | 无此扩展，-32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 RPC | skills/list | 条件支持 | 注入技能注册表 | 技能列表或详情，非法名称 -32602 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · skills/*](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | skills/get | 明确不支持 | 默认无后端 | 无此扩展，-32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 RPC | skills/get | 条件支持 | 注入技能注册表 | 技能列表或详情，非法名称 -32602 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · skills/*](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | tasks/get | 明确不支持 | 默认无后端 | 无此扩展，-32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 RPC | tasks/get | 条件支持 | 任务端口及客户端扩展声明 | 任务快照或更新确认，缺能力 -32021 | 任务取消走 tasks/cancel | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · tasks/*](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | tasks/update | 明确不支持 | 默认无后端 | 无此扩展，-32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 RPC | tasks/update | 条件支持 | 任务端口及客户端扩展声明 | 任务快照或更新确认，缺能力 -32021 | 任务取消走 tasks/cancel | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · tasks/*](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | tasks/cancel | 明确不支持 | 默认无后端 | 无此扩展，-32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 RPC | tasks/cancel | 条件支持 | 任务端口及客户端扩展声明 | 任务快照或更新确认，缺能力 -32021 | 任务取消走 tasks/cancel | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · tasks/*](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 RPC | completion/complete | 条件支持 | 接入补全端口 | 提示或资源参数候选，非法参数 -32602 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpCompletionService.ts) | [通过 · completion/complete 按声明](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | completion/complete | 明确不支持 | 未接入补全端口 | -32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · completion/complete 按声明](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 RPC | resources/read | 条件支持 | 资源端口返回二进制 | base64 内容或带 URI 的缺失错误 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · 资源区分二进制](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 RPC | prompts/get | 条件支持 | 提示端口返回消息列表 | 文本、图片、音频或嵌入资源 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · 资源区分二进制](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 RPC | prompts/get | 条件支持 | 提示端口需要补充输入 | 请求状态绑定方法和参数 | 每轮一次响应 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · 提示重试绑定方法](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 RPC | tools/call | 条件支持 | 成功的工具结果有内容映射 | 校验富内容，过滤私有字段 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · 资源区分二进制](../tests/coverage/wave2/protocols-derive/mcpMethodService.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP/SSE | tools/call | 条件支持 | SSE Accept、令牌和进度回调 | 进度通知与最终结果共用请求流 | 断连取消本次调用 | [处理器](../src/protocols/mcp/mcpHttpServer.ts) | [通过 · 工具进度在同一 POST](../tests/coverage/wave2/protocols-derive/mcpHttpServer.coverage.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | initialize | 明确不支持 | 无现代处理器 | -32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | ping | 明确不支持 | 无现代处理器 | -32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | resources/subscribe | 明确不支持 | 无现代处理器 | -32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP | resources/unsubscribe | 明确不支持 | 无现代处理器 | -32601 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpMethodService.ts) | [通过 · enabled=false](../tests/contract/protocolEvidence.test.ts) |
| MCP 2026-07-28 | 服务端 HTTP/SSE | subscriptions/listen | 条件支持 | SSE Accept 和过滤器 | ack 后按条件通知，重复 ID 为 409 | 取消或断连关闭 | [处理器](../src/protocols/mcp/mcpHttpServer.ts) | [通过 · subscriptions/listen：要求](../tests/coverage/wave2/protocols-derive/mcpHttpServer.coverage.test.ts) |
| MCP 2026-07-28 | 服务端接收 RPC | notifications/cancelled | 条件支持 | 在途请求且归属匹配 | 中止执行，不回业务结果 | 无响应通知 | [处理器](../src/protocols/mcp/mcpServer.ts) | [通过 · 归属一致的取消](../tests/coverage/final4/protocols/attestkern-400a-mcpServer.test.ts) |
| MCP 2026-07-28 | 服务端发出 RPC | notifications/subscriptions/acknowledged | 条件支持 | 订阅匹配且有事件源 | 通知，不匹配不投递 | 取消后停止 | [处理器](../src/protocols/mcp/mcpSubscriptionHub.ts) | [通过 · register：先发](../tests/coverage/protocols/mcp/mcpSubscriptionHub.test.ts) |
| MCP 2026-07-28 | 服务端发出 RPC | notifications/tools/list_changed | 条件支持 | 订阅匹配且有事件源 | 通知，不匹配不投递 | 取消后停止 | [处理器](../src/protocols/mcp/mcpSubscriptionHub.ts) | [通过 · publish：按过滤](../tests/coverage/protocols/mcp/mcpSubscriptionHub.test.ts) |
| MCP 2026-07-28 | 服务端发出 RPC | notifications/prompts/list_changed | 条件支持 | 订阅匹配且有事件源 | 通知，不匹配不投递 | 取消后停止 | [处理器](../src/protocols/mcp/mcpSubscriptionHub.ts) | [通过 · publish：按过滤](../tests/coverage/protocols/mcp/mcpSubscriptionHub.test.ts) |
| MCP 2026-07-28 | 服务端发出 RPC | notifications/resources/list_changed | 条件支持 | 订阅匹配且有事件源 | 通知，不匹配不投递 | 取消后停止 | [处理器](../src/protocols/mcp/mcpSubscriptionHub.ts) | [通过 · publish：按过滤](../tests/coverage/protocols/mcp/mcpSubscriptionHub.test.ts) |
| MCP 2026-07-28 | 服务端发出 RPC | notifications/resources/updated | 条件支持 | 订阅匹配且有事件源 | 通知，不匹配不投递 | 取消后停止 | [处理器](../src/protocols/mcp/mcpSubscriptionHub.ts) | [通过 · publish：按过滤](../tests/coverage/protocols/mcp/mcpSubscriptionHub.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | server/discover | 条件支持 | 配置对端及传输端口 | 协商版本与能力，对端错误按 RPC 处理 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · discover 是首个请求](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | tools/list | 条件支持 | 配置对端及传输端口 | 工具描述列表，对端错误按 RPC 处理 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · tools/list 与 tools/call](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | tools/call | 条件支持 | 配置对端及传输端口 | 工具调用结果，对端错误按 RPC 处理 | 支持 AbortSignal，单次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · tools/list 与 tools/call](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | resources/list | 条件支持 | 配置对端及传输端口 | 资源或提示投影，对端错误按 RPC 处理 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · resources/prompts/ping](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | resources/read | 条件支持 | 配置对端及传输端口 | 资源或提示投影，对端错误按 RPC 处理 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · resources/prompts/ping](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | prompts/list | 条件支持 | 配置对端及传输端口 | 资源或提示投影，对端错误按 RPC 处理 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · resources/prompts/ping](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | prompts/get | 条件支持 | 配置对端及传输端口 | 资源或提示投影，对端错误按 RPC 处理 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · resources/prompts/ping](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | tasks/get | 条件支持 | 配置对端及传输端口 | 任务状态，对端错误按 RPC 处理 | 支持 AbortSignal，单次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · Tasks 结果映射](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | tasks/update | 条件支持 | 配置对端及传输端口 | 任务状态，对端错误按 RPC 处理 | 支持 AbortSignal，单次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · Tasks 结果映射](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | tasks/cancel | 条件支持 | 配置对端及传输端口 | 任务状态，对端错误按 RPC 处理 | 支持 AbortSignal，单次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · Tasks 结果映射](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | skills/list | 条件支持 | 配置对端及传输端口 | 技能列表或详情，对端错误按 RPC 处理 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · Skills 列表](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | skills/get | 条件支持 | 配置对端及传输端口 | 技能列表或详情，对端错误按 RPC 处理 | 无取消，一次应答 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · Skills 列表](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端 RPC | subscriptions/listen | 条件支持 | 配置对端及传输端口 | 确认及通知，对端错误按 RPC 处理 | close 发送取消通知 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | [通过 · subscriptions/listen：ack](../tests/unit/mcpStatelessClient.test.ts) |
| MCP 2026-07-28 | 客户端输入 | roots/list | 未验证 | 仅作 MRTR 子请求，取决于客户能力 | 由输入处理器回填，未配置即拒绝 | 无独立请求流 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | 未验证 |
| MCP 2026-07-28 | 客户端输入 | sampling/createMessage | 未验证 | 仅作 MRTR 子请求，取决于客户能力 | 由输入处理器回填，未配置即拒绝 | 无独立请求流 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | 未验证 |
| MCP 2026-07-28 | 客户端输入 | elicitation/create | 未验证 | 仅作 MRTR 子请求，取决于客户能力 | 由输入处理器回填，未配置即拒绝 | 无独立请求流 | [处理器](../src/protocols/mcp/mcpStatelessClient.ts) | 未验证 |
| MCP 2026-07-28 | 服务端接收 RPC | notifications/initialized | 明确不支持 | 现代会话不要求旧握手 | 旧通知忽略 | 无响应通知 | [处理器](../src/protocols/mcp/mcpServer.ts) | [通过 · 其它通知](../tests/coverage/final4/protocols/attestkern-400a-mcpServer.test.ts) |
| ACP v1 | 接收 stdio | initialize | 已验证支持 | v1 | 会话能力与版本，非法参数 -32602 | 一次应答 | [处理器](../src/protocols/acp/acpServer.ts) | [通过 · ACP 双向](../tests/integration/acpStdioKernel.test.ts) |
| ACP v1 | 接收 stdio | authenticate | 条件支持 | 注入认证器 | 确认身份，拒绝 -32000 | 一次应答 | [处理器](../src/protocols/acp/acpServer.ts) | [通过 · requireAuth：](../tests/coverage/wave2/protocols-derive/acpServer.coverage.test.ts) |
| ACP v1 | 接收 stdio | logout | 条件支持 | 已建连并满足认证要求 | 清除身份 | 无取消，一次应答 | [处理器](../src/protocols/acp/acpServer.ts) | [通过 · requireAuth：](../tests/coverage/wave2/protocols-derive/acpServer.coverage.test.ts) |
| ACP v1 | 接收 stdio | session/new | 已验证支持 | 已建连并满足认证要求 | 分配 sessionId，非法工作区 -32602 | 无取消，一次应答 | [处理器](../src/protocols/acp/acpSessionLifecycle.ts) | [通过 · ACP 双向](../tests/integration/acpStdioKernel.test.ts) |
| ACP v1 | 接收 stdio | session/list | 已验证支持 | 已建连并满足认证要求 | 当前连接会话，非法游标 -32602 | 无取消，一次应答 | [处理器](../src/protocols/acp/acpSessionLifecycle.ts) | [通过 · ACP 双向](../tests/integration/acpStdioKernel.test.ts) |
| ACP v1 | 接收 stdio | session/load | 已验证支持 | 已建连并满足认证要求 | 回放历史再应答，工作区冲突 -32602 | 无取消，一次应答 | [处理器](../src/protocols/acp/acpSessionLifecycle.ts) | [通过 · ACP 双向](../tests/integration/acpStdioKernel.test.ts) |
| ACP v1 | 接收 stdio | session/resume | 已验证支持 | 已建连并满足认证要求 | 仅恢复，不回放，已关闭 -32602 | 无取消，一次应答 | [处理器](../src/protocols/acp/acpSessionLifecycle.ts) | [通过 · ACP 双向](../tests/integration/acpStdioKernel.test.ts) |
| ACP v1 | 接收 stdio | session/close | 已验证支持 | 已建连并满足认证要求 | 释放会话，未知会话 -32602 | 无取消，一次应答 | [处理器](../src/protocols/acp/acpSessionLifecycle.ts) | [通过 · ACP 双向](../tests/integration/acpStdioKernel.test.ts) |
| ACP v1 | 接收 stdio | session/prompt | 已验证支持 | 已建连并满足认证要求 | stopReason，异常 -32603 | session/cancel，单一停止原因 | [处理器](../src/protocols/acp/acpServer.ts) | [通过 · ACP 双向](../tests/integration/acpStdioKernel.test.ts) |
| ACP v1 | 接收 stdio | session/cancel | 条件支持 | 已建连并满足认证要求 | 取消目标回合 | 通知无响应，请求带 ID 则应答 | [处理器](../src/protocols/acp/acpServer.ts) | [通过 · session/cancel：](../tests/coverage/wave2/protocols-derive/acpServer.coverage.test.ts) |
| ACP v1 | 发出 stdio | session/update | 已验证支持 | 实时事件或 load 回放 | sessionId 归属的事件通知 | 按回合结束 | [处理器](../src/protocols/acp/acpEventMapper.ts) | [通过 · ACP 双向](../tests/integration/acpStdioKernel.test.ts) |
| ACP v1 | 发出 RPC | session/request_permission | 条件支持 | 需审批调用 | 客户端选择，错误或伪造按拒绝处理 | 取消或超时结束等待 | [处理器](../src/protocols/acp/acpServer.ts) | [通过 · 权限回包：](../tests/coverage/wave2/protocols-derive/acpServer.coverage.test.ts) |
| ACP v1 | 发出 RPC | elicitation/create | 条件支持 | 对端支持 elicitation | 采集回答，非法响应不生效 | 取消或超时结束等待 | [处理器](../src/protocols/acp/acpServer.ts) | [通过 · 提问上行：](../tests/coverage/wave2/protocols-derive/acpServer.coverage.test.ts) |
| A2A 1.0 | 服务端 HTTP | SendMessage | 已验证支持 | 显式版本头，授权租户 | 提交任务，非法消息 -32602 | 断连或 CancelTask，迟到不得改终态 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| A2A 1.0 | 服务端 HTTP | SendStreamingMessage | 明确不支持 | 默认卡片关闭可选能力 | 拒绝 -32004 | 一次应答 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| A2A 1.0 | 服务端 HTTP | GetTask | 已验证支持 | 显式版本头，授权租户 | 任务快照，未知或跨租户 -32001 | 一次应答 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| A2A 1.0 | 服务端 HTTP | ListTasks | 已验证支持 | 显式版本头，授权租户 | 租户内分页列表，非法页 -32602 | 一次应答 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| A2A 1.0 | 服务端 HTTP | CancelTask | 已验证支持 | 显式版本头，授权租户 | 已取消，重复取消 -32002 | 一次应答 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| A2A 1.0 | 服务端 HTTP | SubscribeToTask | 明确不支持 | 默认卡片关闭可选能力 | 拒绝 -32004 | 一次应答 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| A2A 1.0 | 服务端 HTTP | CreateTaskPushNotificationConfig | 明确不支持 | 默认卡片关闭可选能力 | 拒绝 -32003 | 一次应答 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| A2A 1.0 | 服务端 HTTP | GetTaskPushNotificationConfig | 明确不支持 | 默认卡片关闭可选能力 | 拒绝 -32003 | 一次应答 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| A2A 1.0 | 服务端 HTTP | ListTaskPushNotificationConfigs | 明确不支持 | 默认卡片关闭可选能力 | 拒绝 -32003 | 一次应答 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| A2A 1.0 | 服务端 HTTP | DeleteTaskPushNotificationConfig | 明确不支持 | 默认卡片关闭可选能力 | 拒绝 -32003 | 一次应答 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| A2A 1.0 | 服务端 HTTP | GetExtendedAgentCard | 明确不支持 | 默认卡片关闭可选能力 | 拒绝 -32004 | 一次应答 | [处理器](../src/protocols/a2a/a2aTaskService.ts) | [通过 · R44 A2A](../tests/contract/protocolEvidence.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | ACTIVITY_DELTA | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiActivityMapper.ts) | [通过 · tool_result →](../tests/coverage/protocols/agui/aguiActivityMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | ACTIVITY_SNAPSHOT | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiActivityMapper.ts) | [通过 · tool_call →](../tests/coverage/protocols/agui/aguiActivityMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | CUSTOM | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · question / turn_diff](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | MESSAGES_SNAPSHOT | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · messagesSnapshot：](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | RAW | 未验证 | 仅基线列名，未证实独立产出 | 不承诺产出 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/agUiConformanceVerifier.ts) | 未验证 |
| AG-UI 1.0.5 | 宿主发出事件 | REASONING_ENCRYPTED_VALUE | 未验证 | 仅基线列名，未证实独立产出 | 不承诺产出 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/agUiConformanceVerifier.ts) | 未验证 |
| AG-UI 1.0.5 | 宿主发出事件 | REASONING_END | 未验证 | 仅基线列名，未证实独立产出 | 不承诺产出 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/agUiConformanceVerifier.ts) | 未验证 |
| AG-UI 1.0.5 | 宿主发出事件 | REASONING_MESSAGE_CHUNK | 未验证 | 仅基线列名，未证实独立产出 | 不承诺产出 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/agUiConformanceVerifier.ts) | 未验证 |
| AG-UI 1.0.5 | 宿主发出事件 | REASONING_MESSAGE_CONTENT | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · reasoning：非空](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | REASONING_MESSAGE_END | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · reasoning：非空](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | REASONING_MESSAGE_START | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · reasoning：非空](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | REASONING_START | 未验证 | 仅基线列名，未证实独立产出 | 不承诺产出 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/agUiConformanceVerifier.ts) | 未验证 |
| AG-UI 1.0.5 | 宿主发出事件 | RUN_ERROR | 已验证支持 | 运行流 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventStream.ts) | [通过 · R44 AG-UI](../tests/contract/protocolEvidence.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | RUN_FINISHED | 已验证支持 | 运行流 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventStream.ts) | [通过 · R44 AG-UI](../tests/contract/protocolEvidence.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | RUN_STARTED | 已验证支持 | 运行流 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventStream.ts) | [通过 · R44 AG-UI](../tests/contract/protocolEvidence.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | STATE_DELTA | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · todo / plan](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | STATE_SNAPSHOT | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · todo / plan](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | STEP_FINISHED | 条件支持 | 运行流 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · step：started](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | STEP_STARTED | 条件支持 | 运行流 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · step：started](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | SUBAGENT_ERROR | 未验证 | 仅基线列名，未证实独立产出 | 不承诺产出 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/agUiConformanceVerifier.ts) | 未验证 |
| AG-UI 1.0.5 | 宿主发出事件 | SUBAGENT_FINISHED | 未验证 | 仅基线列名，未证实独立产出 | 不承诺产出 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/agUiConformanceVerifier.ts) | 未验证 |
| AG-UI 1.0.5 | 宿主发出事件 | SUBAGENT_STARTED | 未验证 | 仅基线列名，未证实独立产出 | 不承诺产出 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/agUiConformanceVerifier.ts) | 未验证 |
| AG-UI 1.0.5 | 宿主发出事件 | TEXT_MESSAGE_CHUNK | 未验证 | 仅基线列名，未证实独立产出 | 不承诺产出 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/agUiConformanceVerifier.ts) | 未验证 |
| AG-UI 1.0.5 | 宿主发出事件 | TEXT_MESSAGE_CONTENT | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · assistant：正文](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | TEXT_MESSAGE_END | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · assistant：正文](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | TEXT_MESSAGE_START | 条件支持 | 对应源事件及必要字段 | 按序输出，无单帧应答 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · assistant：正文](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | TOOL_CALL_ARGS | 条件支持 | 对应源事件及必要字段 | 按 toolCallId 配对，错序拒绝 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · tool_call：START](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | TOOL_CALL_CHUNK | 未验证 | 仅基线列名，未证实独立产出 | 不承诺产出 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/agUiConformanceVerifier.ts) | 未验证 |
| AG-UI 1.0.5 | 宿主发出事件 | TOOL_CALL_END | 条件支持 | 对应源事件及必要字段 | 按 toolCallId 配对，错序拒绝 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · tool_call：START](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | TOOL_CALL_RESULT | 条件支持 | 对应源事件及必要字段 | 按 toolCallId 配对，错序拒绝 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · tool_result：成功](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| AG-UI 1.0.5 | 宿主发出事件 | TOOL_CALL_START | 条件支持 | 对应源事件及必要字段 | 按 toolCallId 配对，错序拒绝 | 取消为 RUN_ERROR，单一终态 | [处理器](../src/protocols/agui/aguiEventMapper.ts) | [通过 · tool_call：START](../tests/coverage/protocols/agui/aguiEventMapper.test.ts) |
| Workbench R16 | 宿主 SSE | snapshot | 已验证支持 | view=snapshot 或游标重连 | 整体替换旧历史 | 断连仅停止订阅 | [处理器](../src/kernel/workbench/workbenchServer.ts) | [通过 · 重启后无回卷标记](../tests/contract/workbenchRecovery.test.ts) |
| Workbench R16 | 宿主 SSE | resync | 已验证支持 | 版本变化、跳号或缓冲溢出 | 重新获取权威视图 | 断连仅停止订阅 | [处理器](../src/kernel/workbench/workbenchServer.ts) | [通过 · 回放期间的队列发生跳号](../tests/contract/workbenchRecovery.test.ts) |
| Workbench R16 | 宿主 SSE | question | 已验证支持 | 提问仍未回答 | 临时通知，不占持久序号 | 断连仅停止订阅 | [处理器](../src/kernel/workbench/workbenchServer.ts) | [通过 · 旧客户端首次回放期间提问](../tests/contract/workbenchRecovery.test.ts) |
| Workbench R16 | 宿主 SSE | events | 已验证支持 | 已授权连接 | 顺序投递，不向其他连接重播 | 断连仅停止订阅 | [处理器](../src/kernel/workbench/workbenchServer.ts) | [通过 · 取消订阅后到达的活动](../tests/contract/workbenchRecovery.test.ts) |

以协议、方向、方法及后端条件为键共 119 行。已验证支持 21，条件支持 61，明确不支持 24，未验证 13。

## 冻结的 MCP 场景

只计要求文件 server 清单的 37 个场景。121 条原始记录中 SUCCESS 120，FAILURE 0，WARNING 0，INFO 1，SKIPPED 0。排除 INFO 与 SKIPPED，同一 ID 的任一次失败或警告均覆盖成功。独立计分 85 项，其中成功 85，未通过 0。这组数字不能换算为方法支持率。

### 逐项归因

下表复核历史差异 39 项。位置为本次 checks.json 中从 1 开始的序号，历史现象仅说明原失败原因。

| 检查 ID | 位置 | 触发请求 | 所需条件 | 期望 | 历史现象 | 本次结果 |
|---|---|---|---|---|---|---|
| completion-complete | completion-complete #1 | completion/complete | 补全处理器 | 返回候选项 | -32601，方法不存在 | 通过 |
| prompts-get-embedded-resource | prompts-get-embedded-resource #1 | prompts/get test_prompt_with_embedded_resource | PromptPort | 含资源的提示消息 | 未声明后端，-32601 | 通过 |
| prompts-get-simple | prompts-get-simple #1 | prompts/get test_simple_prompt | PromptPort | 简单文本提示 | 未声明后端，-32601 | 通过 |
| prompts-get-with-args | prompts-get-with-args #1 | prompts/get test_prompt_with_arguments | PromptPort | 按参数替换提示 | 未声明后端，-32601 | 通过 |
| prompts-get-with-image | prompts-get-with-image #1 | prompts/get test_prompt_with_image | PromptPort | 图片提示 | 未声明后端，-32601 | 通过 |
| prompts-list | prompts-list #1 | prompts/list | PromptPort | 列出测试提示 | 未声明后端，-32601 | 通过 |
| resources-list | resources-list #1 | resources/list | ResourcePort | 列出测试资源 | 未声明后端，-32601 | 通过 |
| resources-read-binary | resources-read-binary #1 | resources/read test://static-binary | ResourcePort | 二进制资源 | 未声明后端，-32601 | 通过 |
| resources-read-text | resources-read-text #1 | resources/read test://static-text | ResourcePort | 文本资源 | 未声明后端，-32601 | 通过 |
| resources-templates-read | resources-templates-read #1 | resources/read test://template/123/data | ResourcePort | 解析模板参数 | 未声明后端，-32601 | 通过 |
| sep-2164-data-uri | sep-2164-resource-not-found #3 | resources/read 未知 URI | 资源查找错误映射 | 错误数据包含所请求的 URI | 无 data.uri | 通过 |
| sep-2164-error-code | sep-2164-resource-not-found #2 | resources/read 未知 URI | 资源查找错误映射 | 无此资源时返回 -32602 | -32601 | 通过 |
| sep-2322-elicitation-incomplete | input-required-result-basic-elicitation #1 | tools/call test_input_required_result_elicitation | 多轮输入探针 | 请求客户端交互 | 工具不存在 | 通过 |
| sep-2322-ignore-unexpected-params | input-required-result-ignore-extra-params #1 | tools/call test_input_required_result_elicitation | 多轮输入探针 | 忽略 inputResponses 未知键 | 工具不存在 | 通过 |
| sep-2322-list-roots-incomplete | input-required-result-basic-list-roots #1 | tools/call test_input_required_result_list_roots | 多轮输入探针 | 请求 roots/list | 工具不存在 | 通过 |
| sep-2322-missing-response-rerequests | input-required-result-missing-input-response #1 | tools/call test_input_required_result_elicitation | 多轮输入探针 | 缺输入时重新请求 | 返回 RPC 错误，未重新询问 | 通过 |
| sep-2322-multi-round-r1 | input-required-result-multi-round #1 | tools/call test_input_required_result_multi_round | 多轮输入探针 | 首轮含 requestState 和 inputRequests | 首轮未取得输入与状态 | 通过 |
| sep-2322-multiple-inputs-incomplete | input-required-result-multiple-input-requests #1 | tools/call test_input_required_result_multiple_inputs | 多轮输入探针 | 同时发不同输入请求 | 工具不存在 | 通过 |
| sep-2322-non-tool-incomplete | input-required-result-non-tool-request #1 | prompts/get test_input_required_result_prompt | PromptPort | 非工具调用也能采集输入 | 未声明后端，-32601 | 通过 |
| sep-2322-reject-tampered-state | input-required-result-tampered-state #1 | tools/call test_input_required_result_tampered_state | 多轮输入探针 | 拒绝被修改的 requestState | 未取得初始状态 | 通过 |
| sep-2322-request-state-incomplete | input-required-result-request-state #1 | tools/call test_input_required_result_request_state | 多轮输入探针 | 包含输入与恢复状态 | 工具不存在 | 通过 |
| sep-2322-respect-client-capabilities | input-required-result-capability-check #1 | tools/call test_input_required_result_capabilities | 多轮输入探针 | 仅请求已声明的客户能力 | 工具不存在 | 通过 |
| sep-2322-result-type-included | input-required-result-result-type #1 | tools/call test_input_required_result_elicitation | 多轮输入探针 | 带有 resultType | 工具不存在 | 通过 |
| sep-2322-sampling-incomplete | input-required-result-basic-sampling #1 | tools/call test_input_required_result_sampling | 多轮输入探针 | 发起 sampling/createMessage | 工具不存在 | 通过 |
| sep-2549-prompts-list-caching-hints | caching #2 | prompts/list | PromptPort | 返回 ttlMs 和 cacheScope | 未声明后端，-32601 | 通过 |
| sep-2549-resources-list-caching-hints | caching #3 | resources/list | ResourcePort | 返回 ttlMs 和 cacheScope | 未声明后端，-32601 | 通过 |
| sep-2549-resources-templates-list-caching-hints | caching #4 | resources/templates/list | ResourcePort | 返回 ttlMs 和 cacheScope | 未声明后端，-32601 | 通过 |
| sep-2575-http-server-no-independent-requests-on-stream | server-stateless #23 | tools/call test_streaming_elicitation | 专用探针 | 请求流无独立 RPC | 未注册诊断工具，调用返回 -32601，无法观测探针行为 | 通过 |
| sep-2575-missing-capability-http-400 | server-stateless #16 | tools/call test_missing_capability | 专用探针 | -32021 对应 HTTP 400 | 未注册诊断工具，调用返回 -32601，无法观测探针行为 | 通过 |
| sep-2575-server-no-log-without-loglevel | server-stateless #24 | tools/call test_logging_tool | 专用探针 | 未设日志等级时没有消息 | 未注册诊断工具，调用返回 -32601，无法观测探针行为 | 通过 |
| sep-2575-server-rejects-undeclared-capability | server-stateless #15 | tools/call test_missing_capability | 专用探针 | 拒绝未声明的能力 | 未注册诊断工具，调用返回 -32601，无法观测探针行为 | 通过 |
| sep-2575-server-sends-tools-list-changed-on-subscription | server-stateless #29 | subscriptions/listen + tools/call test_trigger_tool_change | 专用探针 | 订阅者收到工具列表更新 | 未注册诊断工具，调用返回 -32601，无法观测探针行为 | 通过 |
| tools-call-audio | tools-call-audio #1 | tools/call test_audio_content | 专用工具 | 音频内容块 | 工具不存在 | 通过 |
| tools-call-embedded-resource | tools-call-embedded-resource #1 | tools/call test_embedded_resource | 专用工具 | 嵌入资源 | 工具不存在 | 通过 |
| tools-call-error | tools-call-error #1 | tools/call test_error_handling | 专用工具 | 工具业务错误 | 工具不存在 | 通过 |
| tools-call-image | tools-call-image #1 | tools/call test_image_content | 专用工具 | 图片内容块 | 工具不存在 | 通过 |
| tools-call-mixed-content | tools-call-mixed-content #1 | tools/call test_multiple_content_types | 专用工具 | 混合内容块 | 工具不存在 | 通过 |
| tools-call-simple-text | tools-call-simple-text #1 | tools/call test_simple_text | 专用工具 | 简单文本 | 工具不存在 | 通过 |
| tools-call-with-progress | tools-call-with-progress #1 | tools/call test_tool_with_progress | 专用工具 | 进度事件 | 工具不存在 | 通过 |

### 原始记录索引

| 场景 | 序号 | ID | 状态 |
|---|---:|---|---|
| caching | 1 | sep-2549-tools-list-caching-hints | SUCCESS |
| caching | 2 | sep-2549-prompts-list-caching-hints | SUCCESS |
| caching | 3 | sep-2549-resources-list-caching-hints | SUCCESS |
| caching | 4 | sep-2549-resources-templates-list-caching-hints | SUCCESS |
| caching | 5 | sep-2549-resources-read-caching-hints | SUCCESS |
| caching | 6 | sep-2549-ttl-non-negative | SUCCESS |
| caching | 7 | sep-2549-cache-scope-valid | SUCCESS |
| caching | 8 | wire-schema-valid | SUCCESS |
| completion-complete | 1 | completion-complete | SUCCESS |
| completion-complete | 2 | wire-schema-valid | SUCCESS |
| dns-rebinding-protection | 1 | localhost-host-rebinding-rejected | SUCCESS |
| dns-rebinding-protection | 2 | localhost-host-valid-accepted | SUCCESS |
| input-required-result-basic-elicitation | 1 | sep-2322-elicitation-incomplete | SUCCESS |
| input-required-result-basic-elicitation | 2 | sep-2322-elicitation-complete | SUCCESS |
| input-required-result-basic-elicitation | 3 | wire-schema-valid | SUCCESS |
| input-required-result-basic-list-roots | 1 | sep-2322-list-roots-incomplete | SUCCESS |
| input-required-result-basic-list-roots | 2 | sep-2322-list-roots-complete | SUCCESS |
| input-required-result-basic-list-roots | 3 | wire-schema-valid | SUCCESS |
| input-required-result-basic-sampling | 1 | sep-2322-sampling-incomplete | SUCCESS |
| input-required-result-basic-sampling | 2 | sep-2322-sampling-complete | SUCCESS |
| input-required-result-basic-sampling | 3 | wire-schema-valid | SUCCESS |
| input-required-result-capability-check | 1 | sep-2322-respect-client-capabilities | SUCCESS |
| input-required-result-capability-check | 2 | wire-schema-valid | SUCCESS |
| input-required-result-ignore-extra-params | 1 | sep-2322-ignore-unexpected-params | SUCCESS |
| input-required-result-ignore-extra-params | 2 | wire-schema-valid | SUCCESS |
| input-required-result-missing-input-response | 1 | sep-2322-missing-response-rerequests | SUCCESS |
| input-required-result-missing-input-response | 2 | wire-schema-valid | SUCCESS |
| input-required-result-multi-round | 1 | sep-2322-multi-round-r1 | SUCCESS |
| input-required-result-multi-round | 2 | sep-2322-multi-round-r2 | SUCCESS |
| input-required-result-multi-round | 3 | sep-2322-multi-round-r3 | SUCCESS |
| input-required-result-multi-round | 4 | wire-schema-valid | SUCCESS |
| input-required-result-multiple-input-requests | 1 | sep-2322-multiple-inputs-incomplete | SUCCESS |
| input-required-result-multiple-input-requests | 2 | sep-2322-multiple-inputs-complete | SUCCESS |
| input-required-result-multiple-input-requests | 3 | wire-schema-valid | SUCCESS |
| input-required-result-non-tool-request | 1 | sep-2322-non-tool-incomplete | SUCCESS |
| input-required-result-non-tool-request | 2 | sep-2322-non-tool-complete | SUCCESS |
| input-required-result-non-tool-request | 3 | wire-schema-valid | SUCCESS |
| input-required-result-request-state | 1 | sep-2322-request-state-incomplete | SUCCESS |
| input-required-result-request-state | 2 | sep-2322-request-state-complete | SUCCESS |
| input-required-result-request-state | 3 | wire-schema-valid | SUCCESS |
| input-required-result-result-type | 1 | sep-2322-result-type-included | SUCCESS |
| input-required-result-result-type | 2 | wire-schema-valid | SUCCESS |
| input-required-result-tampered-state | 1 | sep-2322-reject-tampered-state | SUCCESS |
| input-required-result-tampered-state | 2 | wire-schema-valid | SUCCESS |
| input-required-result-unsupported-methods | 1 | sep-2322-not-on-unsupported-requests | SUCCESS |
| input-required-result-unsupported-methods | 2 | wire-schema-valid | SUCCESS |
| input-required-result-validate-input | 1 | sep-2322-validate-input-responses | SUCCESS |
| input-required-result-validate-input | 2 | sep-2322-error-on-protocol-error | SUCCESS |
| input-required-result-validate-input | 3 | wire-schema-valid | SUCCESS |
| prompts-get-embedded-resource | 1 | prompts-get-embedded-resource | SUCCESS |
| prompts-get-embedded-resource | 2 | wire-schema-valid | SUCCESS |
| prompts-get-simple | 1 | prompts-get-simple | SUCCESS |
| prompts-get-simple | 2 | wire-schema-valid | SUCCESS |
| prompts-get-with-args | 1 | prompts-get-with-args | SUCCESS |
| prompts-get-with-args | 2 | wire-schema-valid | SUCCESS |
| prompts-get-with-image | 1 | prompts-get-with-image | SUCCESS |
| prompts-get-with-image | 2 | wire-schema-valid | SUCCESS |
| prompts-list | 1 | prompts-list | SUCCESS |
| prompts-list | 2 | wire-schema-valid | SUCCESS |
| resources-list | 1 | resources-list | SUCCESS |
| resources-list | 2 | wire-schema-valid | SUCCESS |
| resources-read-binary | 1 | resources-read-binary | SUCCESS |
| resources-read-binary | 2 | wire-schema-valid | SUCCESS |
| resources-read-text | 1 | resources-read-text | SUCCESS |
| resources-read-text | 2 | wire-schema-valid | SUCCESS |
| resources-templates-read | 1 | resources-templates-read | SUCCESS |
| resources-templates-read | 2 | wire-schema-valid | SUCCESS |
| sep-2164-resource-not-found | 1 | sep-2164-no-empty-contents | SUCCESS |
| sep-2164-resource-not-found | 2 | sep-2164-error-code | SUCCESS |
| sep-2164-resource-not-found | 3 | sep-2164-data-uri | SUCCESS |
| sep-2164-resource-not-found | 4 | wire-schema-valid | SUCCESS |
| server-sse-multiple-streams | 1 | server-accepts-multiple-post-streams | SUCCESS |
| server-sse-multiple-streams | 2 | server-sse-streams-functional | INFO |
| server-stateless | 1 | sep-2575-request-meta-invalid-missing-meta | SUCCESS |
| server-stateless | 2 | sep-2575-http-server-meta-invalid-400 | SUCCESS |
| server-stateless | 3 | sep-2575-request-meta-invalid-missing-protocol-version | SUCCESS |
| server-stateless | 4 | sep-2575-http-server-meta-invalid-400 | SUCCESS |
| server-stateless | 5 | sep-2575-request-meta-invalid-missing-client-capabilities | SUCCESS |
| server-stateless | 6 | sep-2575-http-server-meta-invalid-400 | SUCCESS |
| server-stateless | 7 | sep-2575-request-meta-client-info-optional | SUCCESS |
| server-stateless | 8 | sep-2575-server-implements-discover | SUCCESS |
| server-stateless | 9 | sep-2575-server-identifies-in-result-meta | SUCCESS |
| server-stateless | 10 | sep-2575-server-declares-prompts-in-discover | SUCCESS |
| server-stateless | 11 | sep-2575-discover-capabilities-match-handlers | SUCCESS |
| server-stateless | 12 | sep-2575-server-unsupported-version-error | SUCCESS |
| server-stateless | 13 | sep-2575-http-server-unsupported-version-400 | SUCCESS |
| server-stateless | 14 | sep-2575-http-server-header-mismatch-400 | SUCCESS |
| server-stateless | 15 | sep-2575-server-rejects-undeclared-capability | SUCCESS |
| server-stateless | 16 | sep-2575-missing-capability-http-400 | SUCCESS |
| server-stateless | 17 | sep-2575-http-server-method-not-found-404-initialize | SUCCESS |
| server-stateless | 18 | sep-2575-http-server-method-not-found-404-ping | SUCCESS |
| server-stateless | 19 | sep-2575-http-server-method-not-found-404-logging-setlevel | SUCCESS |
| server-stateless | 20 | sep-2575-http-server-method-not-found-404-resources-subscribe | SUCCESS |
| server-stateless | 21 | sep-2575-http-server-method-not-found-404-resources-unsubscribe | SUCCESS |
| server-stateless | 22 | sep-2575-http-server-method-not-found-404 | SUCCESS |
| server-stateless | 23 | sep-2575-http-server-no-independent-requests-on-stream | SUCCESS |
| server-stateless | 24 | sep-2575-server-no-log-without-loglevel | SUCCESS |
| server-stateless | 25 | sep-2575-server-sends-subscription-ack | SUCCESS |
| server-stateless | 26 | sep-2575-server-tags-subscription-id | SUCCESS |
| server-stateless | 27 | sep-2575-server-honors-notification-filter | SUCCESS |
| server-stateless | 28 | sep-2575-server-sends-prompts-list-changed-on-subscription | SUCCESS |
| server-stateless | 29 | sep-2575-server-sends-tools-list-changed-on-subscription | SUCCESS |
| server-stateless | 30 | sep-2575-http-server-error-jsonrpc-id | SUCCESS |
| tools-call-audio | 1 | tools-call-audio | SUCCESS |
| tools-call-audio | 2 | wire-schema-valid | SUCCESS |
| tools-call-embedded-resource | 1 | tools-call-embedded-resource | SUCCESS |
| tools-call-embedded-resource | 2 | wire-schema-valid | SUCCESS |
| tools-call-error | 1 | tools-call-error | SUCCESS |
| tools-call-error | 2 | wire-schema-valid | SUCCESS |
| tools-call-image | 1 | tools-call-image | SUCCESS |
| tools-call-image | 2 | wire-schema-valid | SUCCESS |
| tools-call-mixed-content | 1 | tools-call-mixed-content | SUCCESS |
| tools-call-mixed-content | 2 | wire-schema-valid | SUCCESS |
| tools-call-simple-text | 1 | tools-call-simple-text | SUCCESS |
| tools-call-simple-text | 2 | wire-schema-valid | SUCCESS |
| tools-call-with-progress | 1 | tools-call-with-progress | SUCCESS |
| tools-call-with-progress | 2 | wire-schema-valid | SUCCESS |
| tools-list | 1 | tools-list | SUCCESS |
| tools-list | 2 | tools-name-format | SUCCESS |
| tools-list | 3 | tools-list-deterministic-order | SUCCESS |
| tools-list | 4 | wire-schema-valid | SUCCESS |
