# 接线审计（M9 硬化收口）

> **一句话**：这份文档回答「文档声明的东西，代码里到底接没接」。
> 机检：`npm run wiring:check`（已并入 `npm run verify` 与 `plan:check` 的 `m9-wiring-audit`）。
> 复现：`node scripts/reachability.mjs .` → `.audit/reach.json`。

---

## 1. 口径（这个审计到底怎么算）

模块图由 `scripts/reachability.mjs` 从 `src/**/*.ts` 的静态 `import` / `export ... from` /
字面量 `import()` 构建；**根 = `package.json` exports 的全部显式键**（8 个）：

| specifier | 源文件 |
| --------- | ------ |
| `.` | `src/index.ts` |
| `./tools` | `src/tools.ts` |
| `./receipts` | `src/receipts.ts` |
| `./sandbox` | `src/sandbox.ts` |
| `./governance` | `src/governance.ts` |
| `./mcp` | `src/mcp.ts` |
| `./workbench` | `src/workbench.ts` |
| `./workbench-view` | `src/workbench-view.ts` |

两套数字并列，**不混用**：

- `unreachableLines`（历史口径，只从 `src/index.ts` 起算）：19,266 行，保留给 `m4-unreachable-lines` 对照；
- `unreachableFromEntriesLines`（正确口径，8 入口）：8,303 行，`wiring:check` 的预算 ≤ 12,000 行。

旧实现只从 `src/index.ts` 起算，把 7 个公开子路径入口整棵判成死代码（127 文件 / 19,858 行），
于是「MCP 服务端已通电」「沙箱实现可构造」在数字上永远显示为孤儿。M9 修正了根集合；
差额（62 文件 / 8,718 行）不是代码变了，而是**测量口径**变了。

**已知测量局限（如实）**：

1. 零入边只由 `src` 内导入边计算——测试文件不算导入者，所以「零入边」的准确读法是
   **「src 内零入边」**，不排除它有独立判据；
2. `package.json` 的 `./*` 通配让每个 `dist/*.js` 都可被深层导入（不承诺兼容），
   因此「不可达」只相对**显式入口**有意义；
3. 行数按 `split('\n').length` 计，每个文件比 wc -l 多 1（884 行固定偏差），
   阈值按同一口径标定，跨工具比较时需减 1/文件；
4. 字面量 `import()` 之外（拼接路径、`require`）不在图内；当前 `src` 无此类用法。

---

## 2. 公开入口可达性（2026-11-06 实测）

| 入口 | 可达行 | 结论 |
| ---- | ------ | ---- |
| `.` | 93,733 | ✅ |
| `./tools` | 9,014 | ✅ |
| `./receipts` | 1,057 | ✅ |
| `./sandbox` | 5,051 | ✅ |
| `./governance` | 2,382 | ✅ |
| `./mcp` | 13,916 | ✅ |
| `./workbench` | 2,223 | ✅ |
| `./workbench-view` | 693 | ✅ |

入口目标缺失、未解析 specifier、未落账的零入边，任一出现 `wiring:check` 即红。

---

## 3. 零入边处置

> 判定 = `src` 内零导入者 **且** 从 8 个公开入口不可达。每条必须在这里给出去向；
> `wiring:check` 逐条核对（文档引用的路径必须真实存在，防旧账悬空）。

| 路径 | 行数 | 处置 | 依据 |
| ---- | ---- | ---- | ---- |
| `src/protocols/mcp/mcpGateway.ts` | 412 | **内部保留（宿主侧 MCP 客户端栈）** | 内核不消费 `mcpServers` 配置；客户端连接由宿主装配。经 `./*` 通配可取，不承诺兼容 |
| `src/kernel/adapters/mcp/sdkMcpConnector.ts` | 222 | **内部保留（SDK 连接器）** | 同上；与 `mcpGateway` 同一条宿主侧装配链 |
| `src/protocols/mcp/mcpAuthFlow.ts` | 210 | **内部保留（OAuth 回环流程）** | `mcpServers[].auth` 目前只被配置校验读取，内核无消费者；见 §6 待办 |
| `src/protocols/acp/index.ts` | 88 | **内部保留（无显式子路径）** | ACP 协议桶；`package.json` 未声明 `./protocols/acp`，只有通配通道。BOUNDARY「迁移桥」删除时一并裁决 |
| `src/protocols/agui/index.ts` | 47 | **内部保留（无显式子路径）** | 同上（AG-UI 协议桶） |

其余零入边都是**公开入口本身**（`src/index.ts`、`src/tools.ts`、`src/receipts.ts`、
`src/sandbox.ts`、`src/governance.ts`、`src/mcp.ts`、`src/workbench.ts`、
`src/workbench-view.ts`）——入口没有导入者是正常形态，不是孤儿。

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

### M9 删除（零引用、零判据、注释指向已删模块）

`filteredToolPort`（A2A 已删）、`pluginPermission`（plugin 树已删）、`webSocketSdkSocket` +
`ports/sdk/sdkSocket`（SDK 树已删）、`askApproval` / `builtinApprovalRules` / `guardianApproval` +
`guardianPrompt`（应用层遗留，无消费者）、`planApproval`（仅被已删的 `askApproval` 引用）、
`sdkPreferredMcpConnector`（自称「生产默认注入」，实际零装配点）、`mcpServerCommand` /
`mcpRegistryClient`（CLI 遗留）。

---

## 4. 声明 → 接线

> 只列**文档里可被外部读者当成承诺**的句子。每条必须能指到一个可达实现与一条判据。

| 声明（来源） | 实现 | 接线路径 | 判据 |
| ------------ | ---- | -------- | ---- |
| 会话事件追加式落盘、按 seq 回放（README「可审计」） | `JsonlStorage` / `SessionRecorder` | 顶层 `Runtime` + `Agent` | `tests/contract/sessionReplay.test.ts` |
| 动作级签名回执链 + 离线复核（README「可审计」） | `ReceiptChain` / `verifyAuditPack` | 顶层 + `receipts` 子路径 | `tests/contract/receiptChain.test.ts`、`receiptTamper.test.ts` |
| 哈希链化遥测可复核（README「可审计」） | `JsonlRuntimeTelemetry` | `governance` 子路径 | `tests/contract/governanceWiring.test.ts` |
| 晋升台账可复核（README「可审计」） | `HashChainPromotionLedger` + `PromotionHistoryService` | `governance` 子路径 | 同上 + `tests/unit/promotionHistoryService.test.ts` |
| 出处出证（README / RECEIPTS） | `ProvenanceIssuer` | `governance` 子路径 | `tests/unit/provenanceCertificate.test.ts` |
| 审批缺省拒绝、沙箱缺省探测（README「fail-closed」） | `DenyApproval` / `probeDefaultSandbox` | 组合根 | `tests/contract/approvalContract.test.ts`、`sandboxFailClosed.test.ts` |
| OS 级隔离实现可构造（README「fail-closed」） | `WindowsNativeSandbox` / Landlock / 容器等 | `sandbox` 子路径 | `tests/contract/sandboxContract.test.ts` |
| 四档信任-隔离阶梯（docs/API「sandbox」） | `IsolationLadder` + `BuiltinWasmRunner` | `sandbox` 子路径 | `tests/unit/isolationLadder.test.ts`、`tests/contract/sandboxSubpathWiring.test.ts` |
| MCP 2026-07-28 服务端（README / API「mcp」） | `McpHttpAssembly` | `mcp` 子路径 | `tests/contract/mcpServeWiring.test.ts` |
| MCP MRTR `input_required`（CHANGELOG / API） | 三个 live handler + `inputRequired` 注入口 | `mcp` 子路径（**需宿主注入**，缺省关闭） | `tests/contract/mcpMrtrWiring.test.ts` |
| 工作台 SSE / 状态投影 / 提问桥（README「工作台」） | `WorkbenchServer` / `WorkbenchHub` / `projectSession` | `workbench` 子路径 | `tests/contract/workbenchBridge.test.ts` |
| 浏览器安全投影（README「workbench-view」） | `projectSession` / `mergeEvents` | `workbench-view` 子路径 | `tests/unit/workbenchViewPurity.test.ts`、`view:check` |
| 内置工具面（README「tools」） | `ShellTool` / 文件工具等 | `tools` 子路径 | `tests/unit/workspaceFileCoordinator.test.ts` |

**仍未接线的声明（不粉饰）**：`config.mcpServers` 的 `auth` 配置只被 `configError` 校验，
内核没有客户端装配点——`mcpAuthFlow` 因此是「可用的实现、未接的配置面」。要么在后续
里程碑把 `mcpServers` 接进 Runtime，要么删除该配置键；在那之前不要把它读成「已支持 OAuth」。

---

## 5. 复现

```bash
node scripts/reachability.mjs .   # 重算 .audit/reach.json（含两套口径）
npm run wiring:check              # 入口完整 / 预算 / 零入边落账 / 文档不悬空
npm run plan:check                # m9-wiring-audit 判据（含本文件小节检查）
```

`wiring:check` 的失败信息会逐条点名：未解析 specifier、exports 目标缺失、入口数不符、
不可达行超预算、零入边未落账、文档引用了不存在的源码路径。

---

## 6. 待办（明确不在 M9 内）

1. `config.mcpServers`：接进 Runtime 或删除（决定后再动 `mcpAuthFlow`）；
2. 通配导出 `./*`：M2 迁移桥删除时一并收窄，ACP/AGUI 两个桶届时按「删除 / 提升为显式入口」裁决；
3. 尾条绑定：`verifyAuditPack(pack, trustStore?, expected?)` 已支持带外 `{receiptCount, tailHash}`，
   但签发侧尚未产出可信摘要——后续里程碑补「随包清单 / 锚定摘要」；
4. 行数口径（每文件 +1）与测试导入者不计入零入边：属于工具口径问题，改动会同时影响
   `m4-source-lines` 的标定，留到下一次测量层重构；
5. **取消传播**：`cancelCurrentRun` 的信号已下传工具上下文（`StepToolExecutor.withCancelSignal`），
   但执行器/提问桥没有与取消竞速——工具执行中或 `ask_user` 等待中按停止仍会跑完当前工具
   （压测：1.2s 工具在 150ms 取消后仍于 1,220ms 返回 `aborted:false`）。修复方向是
   `CancellationToken.race` 接到工具批与 `WorkbenchHub` 的 pending ask；本轮只记录不改语义。
