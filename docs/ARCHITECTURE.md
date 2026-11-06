# 架构（OmniKernel）

> **一句话**：内核 = 四层单向依赖 + 一个组合根 + 一组可替换端口。
> 机检：`npm run arch:check`（运行时依赖无环、跨层边合法、本文件快照与代码一致）；
> 重新生成快照：`npm run arch:update`。

---

## 1. 四层与依赖方向

```text
entry（src/*.ts：index / embed / tools / receipts / sandbox / governance / mcp / workbench …）
   │ 可依赖任意层
   ▼
kernel（主循环 / 上下文 / 工具 / 门禁 / 存储 / 组合根 / 适配器）
   │ 只依赖 contracts + kernel；protocols 仅 adapters/mcp 与 composition（已声明例外）
   ▼
protocols（MCP / ACP / AG-UI 协议实现）
   │ 只依赖 contracts + protocols；kernel 仅经 kernel/protocolsSupport.ts 单一支撑面
   ▼
contracts（端口 / 类型 / 错误 / schema / 版本常量；零实现、零 node: 内建）
```

三条硬规则（`scripts/boundaryCheck.mjs` 查文本、`scripts/archCheck.mjs` 查图）：

1. **contracts 是叶子**：只能依赖 contracts；不允许回指 kernel/protocols/根入口。
2. **protocols 只走单一支撑面**：取用内核能力只能经 `kernel/protocolsSupport.ts`。
3. **kernel 不依赖 protocols**：例外只有组合根 `kernel/composition/` 与 MCP 桥
   `kernel/adapters/mcp/`（两者都是「装配层」，不是业务层）。

> 为什么不用 pnpm workspace / 多包：10 h/周预算下，多包只会把「依赖方向」变成
> 「版本协调」；单向规则 + 两个机检脚本已能挡住同型回归。

---

## 2. 组合根与一次接入

```text
宿主
 └─ createOmniKernel({ workspaceRoot, model, ... })        // @omniharness/kernel/embed
     ├─ ReceiptChain（可选）：工具回合自动签回执 + 链尾摘要
     ├─ WorkbenchHub / WorkbenchServer（可选）：SSE 直播 / 状态投影 / 提问桥
     ├─ ConfigFactory.build(...)                            // 端口 → ResolvedConfig
     ├─ Runtime.createRuntime(config)                        // 统一门禁 / 监督 / 资源闸
     ├─ Agent(runtime)                                       // 主循环
     └─ startMcpServers(runtime)（可选）：连接 config.mcpServers 并注册工具
```

- `createOmniKernel` 是**组合根之上的组合根**：把工作台、MCP 客户端、回执这些可选且重的能力
  一次装好；`kernel.runtime` 是逃生口，未被句柄代理的能力仍可按端口直接使用。
- 不用 `embed` 的宿主仍可走 `ConfigFactory.build` + `Runtime.createRuntime` + `Agent`
  三步（`examples/headless.mjs` 即此路径）。
- 缺省值全部 fail-closed：模型 `MockModel`（不读本机凭据）、审批 `DenyApproval`、
  沙箱探测 OS 隔离、工作台回环、MCP 未配置零连接。

---

## 3. 主循环数据流（一回合）

```text
Agent.runTask(prompt)
 → TurnRunner.run
    → StepRunner.run
       → StepContextBuilder.buildMessages（压缩 / 检索 / 工具 schema 预算）
       → ModelPort.generate（AbortSignal 贯穿，取消即中断）
       → StepToolExecutor（ToolGate 审批+沙箱+计划态 → 资源域闸 → 工具执行）
       → SessionRecorder（事件落盘 + 广播；回执观察者旁路签链）
    → 完成闸门 / 监督内核 / 预算
 → finishSession（write-behind flush、摘要、回执 flush）
```

关键不变量（详见 [MATH.md](MATH.md)）：

- 事件只追加；`rewindTo` 只能向后截断，回卷后快照失效重建；
- 每个 `tool_call` 必须配对 `tool_result`（取消路径除外——整轮以 `CancelledError` 收尾）；
- 压缩确定性：同输入同字节输出，且永不丢用户原始目标；
- 回执链单 issuer 线性：`seq` 连续、`previousReceiptHash` 指向前一条 `payloadHash`。

---

## 4. 扩展点（只认端口）

| 想扩展 | 实现端口 | 注入点 |
| ------ | -------- | ------ |
| 模型厂商 | `ModelPort` | `ConfigFactory.build({ model })` / `createOmniKernel({ model })` |
| 工具 | `ToolPort` / `ExtraTool` | `build({ tools })` / `extraTools` |
| 存储 | `StoragePort` | `build({ storage })`；可选 `append` 通道 |
| 审批 / 沙箱 | `ApprovalPort` / `SandboxPort` | `build({ approvals, sandbox })` |
| 事件 / UI | `EventPort` / `UserResponder` | `build({ events, userResponder })` |
| MCP 客户端 | `McpConnectorPort` | `createOmniKernel({ mcp: { connector } })` |
| 检索 | `RetrievalPort` / `EmbeddingPort` | `build({ retrieval, embedding })` |
| 取消 / 生命周期 | `Agent.cancelCurrentRun` / `OmniKernel.close` | 句柄 |

新增模块的检查清单：

1. 先定端口（`contracts/ports/`），再写实现（`kernel/` 或 `protocols/`）；
2. 新增公开符号必须直接进子路径，顶层只留稳定面（`api:check` 锁 60）；
3. 新增能力必须同时有判据（`tests/`）+ 状态账条目（ROADMAP）+ 接线落账（WIRING）；
4. 跑 `npm run verify`（含 `arch:check` / `wiring:check` / `plan:check`）。

---

## 5. 错误、取消与审计

- **错误**：`OmniError` + 稳定 `ErrorCode`（契约层 `contracts/errors/omniError.ts`）；
  未知错误不伪造 code。
- **取消**：`CancellationToken`（结构化 reason）→ `AbortSignal` 贯穿模型 fetch 与工具执行；
  工具/`ask_user` 等待与取消竞速，回合以 `CancelledError` 收尾且不写「回合失败」。
- **审计**：会话事件 append-only；回执链 JCS + SHA-256 + 可选外部锚；
  `verifyAuditPack(pack, trustStore, summary)` 可检出中间与尾部篡改。

---

<!-- arch:report:start -->
<!-- 本块由 `npm run arch:update` 生成；`npm run arch:check` 校验，勿手改。 -->

## 依赖图快照（机检）

| 层 | 文件 | 行 | 层内边 | 跨层边 |
| -- | ---- | -- | ----- | ------ |
| entry | 11 | 376 | 1 | 51 |
| contracts | 312 | 9,144 | 12 | 0 |
| kernel | 507 | 95,707 | 925 | 89 |
| protocols | 56 | 11,310 | 93 | 24 |

- 运行时依赖环：**0**（Tarjan SCC，`import type` 不计）
- 跨层违规：**0**
- 公开入口/根文件（`src/*.ts`，11 个）：`src/embed.ts` · `src/governance.ts` · `src/index.ts` · `src/mcp.ts` · `src/omniError.ts` · `src/receipts.ts` · `src/sandbox.ts` · `src/tools.ts` · `src/version.ts` · `src/workbench-view.ts` · `src/workbench.ts`

### 高扇入模块 Top 10

| 模块 | 入边 |
| ---- | ---- |
| `src/kernel/util/logger.ts` | 68 |
| `src/contracts/ports/tool/toolNames.ts` | 64 |
| `src/kernel/util/arrayAt.ts` | 21 |
| `src/kernel/protocolsSupport.ts` | 18 |
| `src/protocols/mcp/mcpProtocol.ts` | 16 |
| `src/kernel/search/bm25Index.ts` | 15 |
| `src/kernel/util/runtimeLimits.ts` | 14 |
| `src/kernel/util/workspaceGuard.ts` | 13 |
| `src/contracts/errors/omniError.ts` | 10 |
| `src/contracts/ports/model/model.ts` | 8 |
<!-- arch:report:end -->

---

## 6. 目录导航

| 路径 | 内容 |
| ---- | ---- |
| `src/contracts` | 端口 / 类型 / 错误 / schema / 版本常量（叶子层） |
| `src/kernel/core` | Agent / TurnRunner / StepRunner / 工具执行 / 循环护栏 |
| `src/kernel/context` | 上下文组装、压缩、检索、repo-map |
| `src/kernel/adapters` | 模型 / 存储 / 沙箱 / 工具 / MCP 适配器 |
| `src/kernel/composition` | 组合根（Runtime）与跨端口装配 |
| `src/kernel/receipts` | JCS、回执链、离线复核、锚定 |
| `src/protocols` | MCP / ACP / AG-UI 协议实现 |
| `src/*.ts` | 公开子路径入口（index / embed / tools / receipts / sandbox / governance / mcp / workbench / workbench-view） |
