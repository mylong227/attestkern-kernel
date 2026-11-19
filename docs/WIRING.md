# 接线审计（M9 硬化收口）

> **一句话**：这份文档回答「文档声明的东西，代码里到底接没接」。
> 机检：`npm run wiring:check`（已并入 `npm run verify` 与 `plan:check` 的 `m9-wiring-audit`）。
> 复现：`node scripts/reachability.mjs .` 打印摘要；`--write` 才落 `.audit/reach.json`（门禁不读该文件）。

---

## 1. 口径（这个审计到底怎么算）

模块图由 `scripts/reachability.mjs` 从 `src/**/*.ts` 的静态 `import` / `export ... from` /
字面量 `import()` 构建；**根 = `package.json` exports 的全部显式键**（含深路径承诺；本文只列顶层语义入口）：

| specifier | 源文件 |
| --------- | ------ |
| `.` | `src/index.ts` |
| `./embed` | `src/embed.ts` |
| `./tools` | `src/tools.ts` |
| `./receipts` | `src/receipts.ts` |
| `./sandbox` | `src/sandbox.ts` |
| `./governance` | `src/governance.ts` |
| `./mcp` | `src/mcp.ts` |
| `./agui` | `src/agui.ts` |
| `./workbench` | `src/workbench.ts` |
| `./workbench-view` | `src/workbench-view.ts` |
| `./maintenance` | `src/maintenance.ts` |
| `./eval` | `src/eval.ts` |

两套数字并列，**不混用**：

- `unreachableLines`（历史口径，只从 `src/index.ts` 起算）：20,528 行，保留给 `m4-unreachable-lines` 对照（2026-11-19 随 R20 增量更新）；
- `unreachableFromEntriesLines`（正确口径，全部显式入口）：2,560 行，`wiring:check` 的预算 ≤ 12,000 行；1,231 行固定偏差（口径：totalFiles 计数对齐；2026-11-19 随 R20 增量——M115 厂商一键接线解析器 + M119 收编 createOmniKernel.ts barrel 后回落 1）。

旧实现只从 `src/index.ts` 起算，把 7 个公开子路径入口整棵判成死代码（M9 修正时 127 文件 /
19,858 行 → 42 文件 / 8,303 行；M10 接通 `mcpServers`/客户端栈后进一步降到 24 文件 /
5,017 行；2026-11-08 复测 14 文件 / 3,280 行；同日 AG-UI 提升为 `./agui` 后
**5 文件 / 1,461 行**）。M11 顶层新增 `OmniKernel.create` 后可达面
**152,692 行**（2026-11-10 实测；顶层从此可达工作台/MCP/回执/遥测整棵）；`embed` 只承载类型面，
不引入新的死代码（少量变化来自同期错误目录重排与回执/执行证书接线，零入边已逐条落账）。

**已知测量局限（如实）**：

1. 零入边只由 `src` 内导入边计算——测试文件不算导入者，所以「零入边」的准确读法是
   **「src 内零入边」**，不排除它有独立判据；
2. `package.json` 已无 `./*` 通配；显式 `exports` 341 条导出目标（M123 实测 package.json keys）**不承诺兼容**，
   因此「不可达」只相对**显式入口 / curated 子路径**有意义；
3. 行数按 `split('\n').length` 计，每个文件比 wc -l 多 1（偏差数 = 文件总数，见 §1 头条），
   阈值按同一口径标定，跨工具比较时需减 1/文件；
4. 字面量 `import()` 之外（拼接路径、`require`）不在图内；当前 `src` 无此类用法。

---

## 2. 公开入口可达性（2026-11-20 口径：unreachableLines 20,528 / 全入口口径 2,560 行不可达；详见 §1）

| 入口 | 可达行 | 结论 |
| ---- | ------ | ---- |
| `.` | 125,726 | ✅ |
| `./embed` | 125,339 | ✅（类型面：同一 `OmniKernel.create` 的选项/句柄声明） |
| `./tools` | 9,781 | ✅ |
| `./receipts` | 7,675 | ✅ |
| `./sandbox` | 6,156 | ✅ |
| `./governance` | 2,546 | ✅ |
| `./mcp` | 18,505 | ✅ |
| `./agui` | 5,598 | ✅（AG-UI HTTP/SSE 适配，2026-11-08 提升为显式入口） |
| `./workbench` | 5,769 | ✅ |
| `./workbench-view` | 815 | ✅ |
| `./maintenance` | 1,900 | ✅ |
| `./eval` | 2,900 | ✅ |

入口目标缺失、未解析 specifier、未落账的零入边，任一出现 `wiring:check` 即红。

---

## 3. 零入边处置

> 判定 = `src` 内零导入者 **且** 从全部显式公开入口（当前 340 个）不可达。每条必须在这里给出去向；
> `wiring:check` 逐条核对（文档引用的路径必须真实存在，防旧账悬空）。

| 路径 | 行数 | 处置 | 依据 |
| ---- | ---- | ---- | ---- |
| `src/protocols/mcp/mcpAuthFlow.ts` | 212 | **内部保留（交互式 OAuth 回环流程）** | 配置里的 `auth` 已由 `McpAuthProvider` 消费成 Authorization 头（M10）；浏览器授权码流仍需宿主显式跑 `mcp auth`，内核不自动开回调 |
| `src/protocols/acp/index.ts` | 88 | **公开深路径（`./protocols/acp/index.js`）** | ACP 协议桶；`package.json` 已显式声明该深路径（无 curated `./acp`）。ACP 服务端由编辑器宿主直接装配，内核不自动启动；判据见 `tests/unit/acpServer.test.ts` |
| `src/kernel/adapters/tool/code/codeSandboxWorker.ts` | 209 | **Worker 入口（运行时加载）** | `CodeInterpreter.run` 经 `WorkerEntryUrl.resolve(import.meta.url, 'codeSandboxWorker')` 拉起；静态图看不见 `new Worker(URL)`，故零入边。判据：`tests/unit/codeInterpreter.test.ts` 真跑程序/工具桥/预算 |
| `src/kernel/eval/budgetPolicy.ts` | 44 | **内部保留（评测预算策略，纯逻辑）** | 由 `scripts/eval/longTasksRun.mjs` 经 dist 深路径 import；不进公开面。判据：`tests/unit/budgetPolicy.test.ts` |
| `src/kernel/eval/binomialBound.ts` | 48 | **内部保留（评测统计，纯逻辑）** | 属性测试与研究报告用的 Wilson 上界；只被测试/文档引用，不进公开面。判据：`tests/unit/binomialBound.test.ts` |
| `src/kernel/eval/decompositionBench.ts` | 416 | **内部保留（评测基准，纯逻辑）** | 由 `scripts/eval/decompositionBench.mjs` 经 dist 深路径 import；不进公开面。判据：`tests/unit/decompositionBench.test.ts` |
| `src/kernel/eval/longTaskAgentRunner.ts` | 215 | **内部保留（评测执行器）** | 由 `scripts/eval/longTasksRun.mjs` 经 dist 深路径动态 import；不进公开面，`eval:longtasks` 的一键入口。判据：`tests/unit/longTaskAgentRunner.test.ts` |
| `src/omniError.ts` | 9 | **内部保留（兼容再导出）** | 实现已迁 `src/contracts/errors/omniError.ts`；应用经显式深路径 `@omniharness/kernel/omniError.js` 取 `OmniError`/`ErrorCode`（首个消费者在其 kernel 对接面），故不能删。顶层仍从契约层导出同一实现 |

其余零入边都是**公开入口本身**（`src/index.ts`、`src/embed.ts`、`src/tools.ts`、`src/receipts.ts`、
`src/sandbox.ts`、`src/governance.ts`、`src/mcp.ts`、`src/agui.ts`、`src/workbench.ts`、
`src/workbench-view.ts`、`src/maintenance.ts`、`src/eval.ts`）——入口没有导入者是正常形态，不是孤儿。

### M9 结转（已处置）

| 路径 | 处置 | 说明 |
| ---- | ---- | ---- |
| `src/kernel/adapters/telemetry/jsonlRuntimeTelemetry.ts` | **已接线** | 从 `governance` 子路径导出；`tests/contract/governanceWiring.test.ts` |
| `src/kernel/governance/promotionHistoryService.ts` | **已接线** | 与 `HashChainPromotionLedger` 同批从 `governance` 导出 |
| `src/kernel/adapters/isolation/isolationLadder.ts` | **已接线** | 从 `sandbox` 子路径导出 |
| `src/kernel/adapters/isolation/builtinWasmRunner.ts` | **已接线** | 与阶梯同批导出（阶梯文档承诺的「本仓内置实现」） |
| `src/protocols/mcp/mcpAskUserInputHandler.ts` | **已接线** | `McpHttpAssemblyOptions.inputRequired` + `mcp` 子路径导出 |
| `src/protocols/mcp/mcpApprovalInputHandler.ts` | **已接线** | 同上 |
| `src/protocols/mcp/mcpCompositeInputHandler.ts` | **已接线** | 同上 |

### M10 结转（已处置）

| 路径 | 处置 | 说明 |
| ---- | ---- | ---- |
| `src/kernel/core/stepToolExecutor.ts` | **取消竞速** | 工具执行与 `ToolContext.signal` 竞速；取消即抛 `CancelledError`，不再等工具自然结束 |
| `src/kernel/workbench/workbenchHub.ts` | **挂起提问可取消** | `cancelPending(sessionId)` 清理 pending 并 reject；`ask_user` 取消时调用 |
| `src/kernel/receipts/receiptChain.ts` | **摘要签发侧** | `summary()` / `signSummary()`：对 `JCS(summary)` 签名，供 `AuditPacks.verify` 第三参使用 |
| `src/kernel/adapters/mcp/mcpServersBridge.ts` | **mcpServers 装配** | `McpServersBridge.startFromRuntime(runtime)` 连接 `config.mcpServers` 并注册工具；缺省 `SdkPreferredMcpConnector`（SDK 优先 / 手写回退），远端 auth 由 `McpAuthProvider` 消费 |
| `src/protocols/mcp/mcpGateway.ts` | **已接线** | 经 `McpServersBridge.startFromRuntime` 可达（此前零入边） |
| `src/kernel/adapters/mcp/sdkMcpConnector.ts` | **已接线** | 经 `SdkPreferredMcpConnector` 的 SDK 腿可达 |
| `src/kernel/adapters/mcp/sdkPreferredMcpConnector.ts` | **已接线** | `McpServersBridge` 缺省注入；手写回退腿复用 `mcpConnector`（含 2026-07-28 无状态协商） |

### M22 结转（已处置）

| 路径 | 处置 | 说明 |
| ---- | ---- | ---- |
| `src/kernel/eval/abMetrics.ts` | **内部保留（评测口径库）** | A/B 纯统计口径（pass@k / pass^k / 配对 bootstrap，M22 迁回）；消费方是 `scripts/eval/longTasks.mjs` 与上游工具链——src 内零入边是库形态的正常样子 |
| `src/kernel/eval/longMemEval.ts` | **内部保留（评测口径库）** | LongMemEval-S 本地检索命中代理（recall@k / MRR）；给记忆域当检索质量判据，直连 `LongTermMemoryPort` |
| `src/kernel/eval/longTaskCatalog.ts` | **内部保留（评测口径库）** | 长任务契约（校验/隔离沙箱/验证执行/自检）；执行入口 `scripts/eval/longTasks.mjs`，任务 fixture 待重建 |
| `src/kernel/eval/tracePatchPlanner.ts` | **内部保留（评测口径库）** | trace→patch 提案器：失败信号转可复核补丁计划，不自动落补丁 |
| `src/kernel/adapters/media/sharpImageResizer.ts` | **内部保留（可选缩放适配器）** | sharp 第三方依赖的 `ImageResizerPort` 实现（M22 迁回）；`ViewImageTool` 构造器第二参显式注入才生效——内核零第三方依赖纪律下不默认装配，需要缩放时由宿主注入 |
| `src/kernel/plugin/packGrader.ts` | **内部保留（宿主驱动库面）** | 技能包 A–C 分级（静态扫描 + 沙箱腿 + 差异腿）；原消费者是应用侧 `bundle`/`profile` CLI 命令，内核经 `PluginStackAssembler` 装配的装载路径不经过它——宿主按需调用 |
| `src/kernel/plugin/privateSkillSource.ts` | **内部保留（宿主驱动库面）** | 私有技能包源（严格档签名/信任根校验）；同上，宿主 CLI 消费面 |
| `src/kernel/plugin/sandbox.ts` | **内部保留（宿主驱动库面）** | node:vm 自包含插件沙箱（远程插件的纵深防御层，强隔离在 Worker）；`PluginLoader` 远程路径与 `PackGrader` 沙箱腿按需调用 |
| `src/contracts/ports/context/vectorStorePort.ts` | **端口契约（M72 广度对齐面）** | `VectorStorePort` 外部向量库对齐面——内核只认端口，不内置实现；宿主/第三方实现经 `OmniHarnessRuntime.vectorStore?` 注入 |

### M9 删除（零引用、零判据、注释指向已删模块）

`filteredToolPort`（A2A 已删）、`pluginPermission`（plugin 树已删）、`webSocketSdkSocket` +
`ports/sdk/sdkSocket`（SDK 树已删）、`askApproval` / `builtinApprovalRules` / `guardianApproval` +
`guardianPrompt`（应用层遗留，无消费者）、`planApproval`（仅被已删的 `askApproval` 引用）、
`mcpServerCommand` / `mcpRegistryClient`（CLI 遗留）。

> `sdkPreferredMcpConnector` 曾在 M9 按「自称生产默认、实际零装配点」删除；M26 为清偿应用侧
> 影子重新引入并导出，2026-11-08 起由 `McpServersBridge` 缺省注入（不再零装配点）。历史条目
> 保留说明，不再列为已删。

---

## 4. 声明 → 接线

> 只列**文档里可被外部读者当成承诺**的句子。每条必须能指到一个可达实现与一条判据。

| 声明（来源） | 实现 | 接线路径 | 判据 |
| ------------ | ---- | -------- | ---- |
| 会话事件追加式落盘、按 seq 回放（README「可审计」） | `JsonlStorage` / `SessionRecorder` | 顶层 `Runtime` + `Agent` | `tests/contract/sessionReplay.test.ts` |
| 动作级签名回执链 + 离线复核（README「可审计」） | `ReceiptChain` / `AuditPacks.verify` | 顶层 + `receipts` 子路径 | `tests/contract/receiptChain.test.ts`、`receiptTamper.test.ts` |
| 哈希链化遥测可复核（README「可审计」） | `JsonlRuntimeTelemetry` | `governance` 子路径 | `tests/contract/governanceWiring.test.ts` |
| 晋升台账可复核（README「可审计」） | `HashChainPromotionLedger` + `PromotionHistoryService` | `governance` 子路径 | 同上 + `tests/unit/promotionHistoryService.test.ts` |
| 出处出证（README / RECEIPTS） | `ProvenanceIssuer` | `governance` 子路径 | `tests/unit/provenanceCertificate.test.ts` |
| 审批缺省拒绝、沙箱缺省探测（README「fail-closed」） | `DenyApproval` / `probeDefaultSandbox` | 组合根 | `tests/contract/approvalContract.test.ts`、`sandboxFailClosed.test.ts` |
| OS 级隔离实现可构造（README「fail-closed」） | `WindowsNativeSandbox` / Landlock / 容器等 | `sandbox` 子路径 | `tests/contract/sandboxContract.test.ts` |
| 四档信任-隔离阶梯（docs/API「sandbox」） | `IsolationLadder` + `BuiltinWasmRunner` | `sandbox` 子路径 | `tests/unit/isolationLadder.test.ts`、`tests/contract/sandboxSubpathWiring.test.ts` |
| MCP 2026-07-28 服务端（README / API「mcp」） | `McpHttpAssembly` | `mcp` 子路径 | `tests/contract/mcpServeWiring.test.ts` |
| MCP MRTR `input_required`（CHANGELOG / API） | 三个 live handler + `inputRequired` 注入口 | `mcp` 子路径（**需宿主注入**，缺省关闭） | `tests/contract/mcpMrtrWiring.test.ts` |
| AG-UI HTTP/SSE 适配（README / API「protocols」） | `AgUiHttpServer` / `AgUiEventStream` | `agui` 子路径 | `tests/contract/aguiServeWiring.test.ts` |
| 工作台 SSE / 状态投影 / 提问桥（README「工作台」） | `WorkbenchServer` / `WorkbenchHub` / `projectSession` | `workbench` 子路径 | `tests/contract/workbenchBridge.test.ts` |
| 取消可协作（`AgentPort.cancelCurrentRun` 语义） | `StepToolExecutor.raceAbort` / `WorkbenchHub.cancelPending` | 主循环 + `workbench` 子路径 | `tests/contract/cancellationPropagation.test.ts` |
| 回执尾条可复核（`AuditPacks.verify` 第三参） | `ReceiptChain.signSummary()` | `receipts` 子路径 | `tests/contract/receiptSummary.test.ts` |
| MCP 客户端服务器（`config.mcpServers`） | `McpServersBridge` / `SdkPreferredMcpConnector` | `mcp` 子路径 | `tests/contract/mcpServersWiring.test.ts`、`tests/unit/sdkPreferredMcpConnector.test.ts`、`tests/unit/mcpAuthProvider.test.ts` |
| 一次接入全部宿主侧能力（README 快速开始 / API §1） | `OmniKernel.create` | 顶层 + `embed` 类型面（自动装配工作台 / MCP 客户端 / 可选 MCP 服务端 / 回执） | `tests/contract/embedOneCall.test.ts` |
| 浏览器安全投影（README「workbench-view」） | `projectSession` / `mergeEvents` | `workbench-view` 子路径 | `tests/unit/workbenchViewPurity.test.ts`、`view:check` |
| 内置工具面（README「tools」） | `ShellTool` / 文件工具等 | `tools` 子路径 | `tests/unit/workspaceFileCoordinator.test.ts` |

**仍未接线的声明（不粉饰）**：`config.mcpServers` 的客户端装配点已由 M10 的
`McpServersBridge` 补上（缺省 `SdkPreferredMcpConnector`；远端 `auth` 由 `McpAuthProvider`
消费成 Authorization 头）。**仍不由内核自动做**的是**交互式 OAuth 授权码回环**——
`mcpAuthFlow` 是可用实现，但浏览器回调需宿主显式跑 `mcp auth`；不要把它读成「内核替你完成 OAuth 登录」。

---

## 5. 复现

```bash
node scripts/reachability.mjs . --write   # 显式落 .audit/reach.json（默认只打印摘要，两套口径都在摘要里）
npm run wiring:check              # 入口完整 / 预算 / 零入边落账 / 文档不悬空
npm run plan:check                # m9-wiring-audit 判据（含本文件小节检查）
```

`wiring:check` 的失败信息会逐条点名：未解析 specifier、exports 目标缺失、入口数不符、
不可达行超预算、零入边未落账、文档引用了不存在的源码路径。

---

## 6. 已知边界（原「待办」已分类）

| 项 | 状态 | 说明 |
| -- | ---- | ---- |
| 摘要分发通道 | **宿主产品决定** | `signSummary()` 能签发、`AuditPacks.verify` 能验签并检出尾篡改，三件套已写 `summary.json`；用文件/公告/锚定绑定哪种渠道由部署方选（[RESIDUAL.md](RESIDUAL.md) H4） |
| 行数口径（每文件 +1 / 测试导入者） | **工具债（非功能）** | 改动会同时影响 `m4-source-lines` 的历史可比性，留到下一次测量层重构（[RESIDUAL.md](RESIDUAL.md) H7） |
| 交互式 OAuth | **宿主职责** | `auth` 的 bearer/oauth 令牌已被消费；浏览器授权码回环仍由宿主显式跑 `mcp auth`（`mcpAuthFlow` 是可用实现，内核不在启动时自动开回调；[RESIDUAL.md](RESIDUAL.md) H1） |

> 2026-11-08 闭环：原「通配导出 `./*` 收窄 / ACP/AGUI 桶裁决」已落地——通配在 M21 删除，
> AG-UI 提升为 `./agui`，ACP 保留显式深路径 `./protocols/acp/index.js` 并由
> `tests/unit/acpServer.test.ts` 钉住。
>
> 2026-11-14 收尾：原「待办」三条不再悬空——逐条归入宿主职责/工具债，并登记总账
> [RESIDUAL.md](RESIDUAL.md)；本文件不再重复维护状态。







