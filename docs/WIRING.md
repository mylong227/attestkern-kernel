# 接线审计

> **一句话**：回答「声明的东西，代码里到底接没接」——只记结构事实，不记会过期的数字。
>
> 机检：`npm run wiring:check`（`npm run verify` 内）。
> 复现：`node scripts/reachability.ts .`（摘要）；`--write` 才落 `.audit/reach.json`。

---

## 1. 口径

模块图由 `scripts/reachability.ts` 从 `src/**/*.ts` 的静态 `import` / `export ... from` /
字面量 `import()` 构建；**根 = `package.json` exports 的 14 条显式键**（2 根 + 12 curated；深路径闭包 0）。

- 行数按 `split('\n').length` 计（每文件比 `wc -l` 多 1）；
- 零入边只由 `src` 内导入边计算：**「零入边」= src 内没有导入者**，不排除它有独立判据；
- 不可达行数**不在本文档写死**（会随每次重构变化）：唯一读数在 `npm run drift:check`
  的 `reach.indexUnreachableLines` 行，预算只降不升。

---

## 2. 零入边处置

> 判定 = `src` 内零导入者 **且** 从全部显式公开入口不可达。每条必须给出去向；
> `wiring:check` 逐条核对（文档引用的路径必须真实存在，防旧账悬空）。

| 路径 | 处置 | 依据 |
| ---- | ---- | ---- |
| `src/protocols/mcp/mcpAuthFlow.ts` | **内部保留（交互式 OAuth 回环）** | `auth` 已由 `McpAuthProvider` 消费成 Authorization 头；浏览器授权码流需宿主显式跑 `mcp auth` |
| `src/protocols/acp/index.ts` | **内部协议入口（非包 exports）** | 原 `/protocols` 语义桶已于 2026-12-25 删除；由编辑器宿主按需直接装配，内核不自动启动；判据 `tests/unit/acpServer.test.ts` 与 ACP 集成测试 |
| `src/kernel/adapters/tool/code/codeSandboxWorker.ts` | **Worker 入口（运行时加载）** | `CodeInterpreter.run` 经 `WorkerEntryUrl` 拉起；静态图看不见 `new Worker(URL)` |
| `src/kernel/adapters/isolation/isolationVmWorker.ts` | **Worker 入口（运行时加载）** | `IsolationLadder.runInVm` 经 `WorkerEntryUrl` 拉起；静态图看不见 `new Worker(URL)`；宿主级未处理 rejection / 动态 import 崩溃只终止执行线程 |
| `src/kernel/plugin/worker/pluginWorkerMain.mjs` | **子进程入口（运行时 spawn）** | 不可信插件的唯一执行宿主：`PluginWorkerSupervisor` 经 `WorkerSpawnSpecBuilder` spawn；静态图看不见子进程边界 |
| `src/kernel/eval/decompositionBench.ts` | **内部保留（评测基准）** | 由 `scripts/eval/decompositionBench.ts` 直接读 dist 文件（不经包 exports） |
| `src/kernel/eval/longTaskAgentRunner.ts` | **内部保留（评测执行器）** | 由 `scripts/eval/longTasksRun.ts` 动态 import；`eval:longtasks` 的入口 |
| `src/attestError.ts` | **公开入口（attestError 子路径）** | 应用经 `@attestkern/kernel/attestError.js` 或顶层取 `AttestError` / `ErrorCode`；实现已迁 `src/contracts/errors/attestError.ts` |
| `src/kernel/adapters/media/sharpImageResizer.ts` | **内部保留（可选适配器）** | sharp 的 `ImageResizerPort` 实现；`ViewImageTool` 构造器显式注入才生效，内核不默认装配第三方依赖 |
| `src/kernel/eval/longMemEval.ts` | **内部保留（评测口径库）** | LongMemEval-S 检索命中代理；由评测脚本消费，不进公开面 |
| `src/kernel/eval/tracePatchPlanner.ts` | **内部保留（评测口径库）** | trace→patch 提案器；纯逻辑，由评测脚本消费 |
| `src/kernel/plugin/sandbox.ts` | **内部保留（宿主驱动库面）** | node:vm 自包含插件沙箱；`PluginLoader` 远程路径按需调用 |
| `src/kernel/core/memory/memoryConsolidator.ts` | **已接线（R3 回合间固化）** | TurnRunner 收尾 → StepRunner → 同一 MemoryExtractor；经 EffectExecutor，增量至多 500 条，效果事件进入存档与 AAT，等待固化后完成持久化；判据 `tests/contract/memoryDirectoryTool.test.ts` |
| `src/contracts/ports/context/vectorStorePort.ts` | **端口契约** | 外部向量库对齐面；内核只认端口，不内置实现 |
| `src/kernel/eval/longTaskCatalog/longTaskCatalog.ts` | **内部保留（评测目录）** | 长任务目录聚合，由 `scripts/eval/longTasksRun.ts` 经 dist 消费 |
| `src/kernel/eval/longTaskCatalog/longTaskRunPlan.ts` | **内部保留（评测执行）** | 长任务运行计划，评测脚本经 dist 消费 |
| `src/kernel/eval/longTaskCatalog/longTaskSelfCheck.ts` | **内部保留（评测自检）** | 参考解自检，评测脚本经 dist 消费 |
| `src/kernel/eval/longTaskCatalog/longTaskSessionUsage.ts` | **内部保留（评测计量）** | token/费用计量投影，评测脚本经 dist 消费 |
| `src/kernel/eval/longTaskCatalog/longTaskTranscripts.ts` | **内部保留（评测转录）** | 转录归一，评测脚本经 dist 消费 |
| `src/kernel/eval/longTaskCatalog/longTaskTaskSummary.ts` | **内部保留（评测摘要）** | 任务摘要投影，评测脚本经 dist 消费 |
| `src/contracts/ports/security/capflow/capFlowRule.ts` | **端口契约（细分类型）** | CapFlow 规则类型，经 `capflow` 端口按需引用 |
| `src/kernel/context/lexicalCrossEncoder.ts` | **内部保留（检索降级层）** | RerankPort 零依赖词法精排，宿主按检索预算档显式注入替换 ModelReranker；内核不默认装配 |

以下模块原先仅通过已退役的 `/runtime`、`/adapters`、`/contracts` 或 `/protocols` 暴露给测试与可选宿主；入口移除后静态零入边。保留为内部实现，等真实消费者迁完或删除；现有单元、覆盖率和契约测试仍是判据。

| 路径 | 处置 | 依据 |
| --- | --- | --- |
| `src/kernel/automation/routineScheduler.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/asset/assetPackInstaller.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/vault/cryptoVault.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/plugin/privateSkillSource.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/util/workspaceSafeFs.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/rpc/sdkClient.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/plugin/packGrader.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/approval/guardianApproval.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/util/quantileSketch.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/autonomy/graphStore.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/kv/sqliteKv.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/storage/encryptedStorage.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/telemetry/readonlyTraceReader.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/transport/wsConnection/wsServer.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/worker/externalCliWorker.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/protocol/rpcClientGenerator.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/composition/doctorReportBuilder.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/util/portablePath.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/vault/envVault.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/util/concurrency/retry.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/transport/webSocketSdkSocket.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/telemetry/sessionEventReader.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/core/durable/durableResumeGuard.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/util/mimeType.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/config/credentialResolver.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/kv/memoryKv.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/receipts/rekorV2AnchorAdapter.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/event/compositeEventPort.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/approval/askApproval.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/config/configRebase.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/escalation/autoEscalation.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/util/localDay.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/adapters/escalation/askEscalation.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/util/jsonObjectFile.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/kernel/plugin/bundleCodec.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/contracts/ports/telemetry/traceIntrospection/traceReadResult.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |
| `src/contracts/ports/telemetry/traceIntrospection/traceReadRequest.ts` | **内部保留（测试专用 / 已不能由公开入口取用）** | 移出已退役的公开入口后静态零入边；仓内已有行为/契约测试直接导入；不由此推断应删除实现 |

阶段 1 步骤 4 已把 `configComposer.ts` / `moduleManifest.ts` / `moduleContribution.ts` 经
`configSnapshotComposer.ts` 接入 bootstrap 组合根，三者已转为有入边，故从本表移除
（判据见 `tests/unit/config/configSnapshotComposer.test.ts`）。

其余零入边都是公开入口本身（`src/index.ts`、`src/embed.ts`、`src/tools.ts` 等）——
入口没有导入者是正常形态，不是孤儿。

---

## 3. 复现

```bash
node scripts/reachability.ts .   # 入口/可达性摘要（不写盘）
npm run wiring:check             # 入口完整 / 零入边落账 / 文档路径不悬空
npm run drift:check              # 不可达行等 20 项指标（风险项只降不升）
```

---

## 4. 已知边界（宿主职责，不是内核缺口）

| 项 | 状态 | 说明 |
| -- | ---- | ---- |
| 摘要分发通道 | **宿主产品决定** | `signSummary()` 能签发、`AuditPacks.verify` 能验签；渠道由部署方选 |
| 交互式 OAuth | **宿主职责** | 浏览器授权码回环由宿主显式跑 `mcp auth`；`mcpAuthFlow` 是可用实现，不在启动时自动开回调 |
