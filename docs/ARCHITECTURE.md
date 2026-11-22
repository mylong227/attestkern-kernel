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

三条硬规则（`scripts/boundaryCheck.ts` 查文本、`scripts/archCheck.ts` 查图）：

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
 └─ OmniKernel.create({ workspaceRoot, model, ... })        // @omniharness/kernel/embed
     ├─ ReceiptChain（可选）：工具回合自动签回执 + 链尾摘要
     ├─ WorkbenchHub / WorkbenchServer（可选）：SSE 直播 / 状态投影 / 提问桥
     ├─ ConfigFactory.build(...)                            // 端口 → ResolvedConfig
     ├─ Runtime.createRuntime(config)                        // 统一门禁 / 监督 / 资源闸
     ├─ Agent(runtime)                                       // 主循环
     └─ startMcpServers(runtime)（可选）：连接 config.mcpServers 并注册工具
```

- `OmniKernel.create()` 是**组合根之上的组合根**：把工作台、MCP 客户端、回执这些可选且重的能力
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
| 模型厂商 | `ModelPort` | `ConfigFactory.build({ model })` / `OmniKernel.create({ model })` |
| 工具 | `ToolPort` / `ExtraTool` | `build({ tools })` / `extraTools` |
| 存储 | `StoragePort` | `build({ storage })`；可选 `append` 通道 |
| 审批 / 沙箱 | `ApprovalPort` / `SandboxPort` | `build({ approvals, sandbox })` |
| 事件 / UI | `EventPort` / `UserResponder` | `build({ events, userResponder })` |
| MCP 客户端 | `McpConnectorPort` | `OmniKernel.create({ mcp: { connector } })` |
| 检索 | `RetrievalPort` / `EmbeddingPort` | `build({ retrieval, embedding })` |
| 取消 / 生命周期 | `Agent.cancelCurrentRun` / `OmniKernel.close` | 句柄 |

新增模块的检查清单：

1. 先定端口（`contracts/ports/`），再写实现（`kernel/` 或 `protocols/`）；
2. 新增公开符号必须直接进子路径，顶层只留稳定面（`api:check` 锁 60）；
3. 新增能力必须同时有判据（`tests/`）、接线落账（WIRING）与**不抬高 `drift:check` 预算**；
4. 跑 `npm run verify`（含 `arch:check` / `wiring:check` / `drift:check`）。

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
| entry | 14 | 635 | 1 | 82 |
| contracts | 387 | 12,823 | 18 | 0 |
| kernel | 774 | 142,729 | 2060 | 136 |
| protocols | 61 | 12,393 | 105 | 50 |

- 运行时依赖环：**0**（Tarjan SCC，`import type` 不计）
- 跨层违规：**0**
- 公开入口/根文件（`src/*.ts`，14 个）：`src/agui.ts` · `src/embed.ts` · `src/eval.ts` · `src/governance.ts` · `src/index.ts` · `src/maintenance.ts` · `src/mcp.ts` · `src/omniError.ts` · `src/receipts.ts` · `src/sandbox.ts` · `src/tools.ts` · `src/version.ts` · `src/workbench-view.ts` · `src/workbench.ts`

### 高扇入模块 Top 10

| 模块 | 入边 |
| ---- | ---- |
| `src/kernel/util/kernelTexts.ts` | 356 |
| `src/kernel/util/errorMessage.ts` | 119 |
| `src/kernel/util/logger.ts` | 106 |
| `src/contracts/ports/tool/toolNames.ts` | 81 |
| `src/kernel/util/toolTexts.ts` | 52 |
| `src/kernel/protocolsSupport.ts` | 42 |
| `src/kernel/util/harnessTexts.ts` | 41 |
| `src/kernel/receipts/jcs.ts` | 24 |
| `src/kernel/util/arrayAt.ts` | 22 |
| `src/protocols/mcp/mcpProtocol.ts` | 21 |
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
| `src/kernel/maintenance` | 会话保留策略 / 临时产物清扫 / 会话目录单一事实源 |
| `src/kernel/receipts` | JCS、回执链、离线复核、锚定 |
| `src/protocols` | MCP / ACP / AG-UI 协议实现 |
| `src/*.ts` | 公开子路径入口（index / embed / tools / receipts / sandbox / governance / mcp / agui / workbench / workbench-view / maintenance / eval） |

---

## 7. 组织架构图谱（目录 = 内容域，层级 = 组织）

> **定位一句话：模型是大脑，内核是中枢神经系统，应用只是壳。**
> 大脑（`ModelPort`，可插拔）负责想；中枢负责把「所见」准确组装给大脑、把「所动」管成
> 可审计事件、把「想错的」拦在完成闸门外；壳（CLI / Web / Desktop，不在本仓）只做呈现。
> 任何人拿本内核做套壳 UI 或魔改发行版，能力面都收在顶层 60 符号与子路径里。
> 「通电」指 `OmniKernel.create()` / 组合根的装配事实（运行时查 `kernel.capabilities()`）；
> 成熟度 L0/L1/L2 由 `maturity:check` 机检。

### 7.1 三层组织

```text
壳（应用层，OmniHarness 仓）  CLI / Web / Desktop —— 只做呈现与交互
 │ 只依赖 @omniharness/kernel
 ▼
中枢（本仓 kernel，五组职能）
 ├─ 认知支撑组 —— 让大脑看得准（所见即所得）
 ├─ 执行组     —— 让大脑动得了手（每步可审计）
 ├─ 自省组     —— 让过程可验证、可晋升
 ├─ 接入组     —— 让外部世界接得上（装配与协议）
 └─ 安全组     —— 让危险进不来（fail-closed）
 ▼
大脑（模型）                  ModelPort：OpenAI 兼容 / Anthropic / llama.cpp / 自写，同权可插拔
```

### 7.2 职能组与岗位

| 组 | 目录 | 组内位置 | 职责 | 通电 | 成熟度 |
| -- | ---- | -------- | ---- | ---- | ------ |
| 认知支撑 | `kernel/context` | 组长 | 上下文组装 / 压缩 / 检索 / repo-map / 语义索引缓存 + 混合排序 | repoMap 默认开（`OMNI_REPO_MAP=0` 关）；压缩默认开；语义召回 env `OMNI_SEMANTIC_RECALL=1` 开（缺省纯 BM25） | L1/L2（repoMap 1 项 L0） |
| 认知支撑 | `kernel/search` | 组员 | BM25 索引 + `tool_search` 工具动态发现（不让大脑一次看全部工具） | 默认开 | L1 |
| 认知支撑 | `kernel/skill` | 组员 | 技能注册 / SKILL.md 自动发现 / 稀疏化注入 | 默认开 | L1 |
| 认知支撑 | `kernel/capability` | 组员 | 能力评估与 schema 注册（`capability_metadata` 工具） | 门控 `capability.enabled`（缺省关） | L1 |
| 执行 | `kernel/core` | 组长 | Agent 主循环 / StepRunner / 工具执行 / 循环护栏 / 复杂度分类与规划触发 / 证据台账 / 完成闸门 | 默认开（规划提示注入 `OMNI_PLANNING_GUARD=0` 可关） | L1/L2 |
| 执行 | `kernel/autonomy` | 组员 | `run_goal` 目标循环 / `run_workflow` DAG 编排 / workflow 守护与隔离 | 默认开（三工具恒注册） | L1 |
| 执行 | `kernel/subagent` | 组员 | 子代理编排 / 运行器 / 工具子集 / 工作树隔离 | 默认开（`subagent` 工具恒注册） | L1 |
| 执行 | `kernel/worker` | 组员 | Worker 注册表与 `delegate` 委派 | 门控 config `workers`（缺省不注册） | 薄区 |
| 执行 | `kernel/native` | 组员 | NativeBackend（.node 原生加速） | 门控 config `native` | — |
| 执行 | `kernel/adapters` | 跨组 | 模型 / 存储 / 审批 / 沙箱 / 工具默认适配器 + **记忆**（长期记忆 / 时序事实图 / 间隔重复 / 时间衰减 / AES-GCM） | 记忆默认开（remember/recall 恒注册，`memoryConsolidate:false` 关巩固） | L1 |
| 自省 | `kernel/receipts` | 组长 | JCS 规范化 / 回执链 / Merkle 证书 / 审计包 / 选择性披露 | 默认开（`receipts:false` 可关） | L1/L2 |
| 自省 | `kernel/evolution` | 组员 | RLVR 自进化环：可验证奖励 / 失败模式挖掘 / 成功模式蒸馏 / 晋升台账 | 门控 `evolutionRlvr.enabled`（缺省关） | L0/L1 |
| 自省 | `kernel/supervisor` | 组员 | 监督内核与健康信号（危险工具清单） | 默认开 | L1 |
| 自省 | `kernel/governance` | 组员 | 晋升历史 / 出处签发 | 经 `src/governance.ts` 公开出出口；evolution kernel 路径装配 | L1 |
| 自省 | `kernel/observability` | 组员 | OTLP trace / 长期运行哈希链遥测 | env `OTEL_EXPORTER_OTLP_ENDPOINT` / 选项 `telemetry` 门控 | 薄区 |
| 自省 | `kernel/eval` | 组员（M22 迁回 + M31 应用件收编） | 评测口径库：A/B 统计（pass@k / pass^k）/ LongMemEval-S 检索命中 / 长任务契约 / trace→patch 提案 / 模型能力探针 / 注入度量 | 经 `./eval` 子路径公开；执行入口 `scripts/eval/longTasks.mjs` | L0/L1 |
| 认知支撑 | `kernel/media` | 组员（M22 迁回） | 多模态感知地基：GIF 全链解码 / PNG 编码 / 媒体嗅探 / 帧采样（零第三方依赖） | 栈恒装配（`MediaStack` 随种子下行）；`view_image`/`view_media` 恒注册；视频路径需本机 ffmpeg 如实降级 | L1 |
| 接入 | `kernel/plugin` | 组员（M22 迁回） | 插件体系：manifest / 权限门禁 / 注册表 / node:vm 沙箱 / 技能包分级 / Worker 隔离 | 门控 `plugin.enabled`（缺省关：加载外部代码 opt-in）；权限白名单缺省 denyAll；`pluginStack` 切片入 `ResolvedConfig` | L0/L1 |
| 接入 | `kernel/composition` | 组长 | Runtime 组合根与跨端口装配 | 组合根本体 | — |
| 接入 | `kernel/config` | 组员 | ConfigFactory / 各 stack assembler / 工具注册表 | 装配必经 | — |
| 接入 | `kernel/bootstrap` | 组员 | `OmniKernel.create()` 一次接入 | 组合根之上的组合根 | L1 |
| 接入 | `src/protocols` | 组员 | MCP / ACP / AG-UI 协议实现与桥 | MCP 客户端 `config.mcpServers` 非空自动连；`mcpServe:true` 作服务端 | L1 |
| 接入 | `kernel/transport` | 组员 | Line / WS 帧传输 | 仅 protocolsSupport 与 mcpServe(stdio) 消费，**无组合根默认件** | 薄区 |
| 接入 | `kernel/rpc` | 组员 | JSON-RPC | 组合根内消费 | 薄区 |
| 接入 | `kernel/workbench` | 组员 | 工作台 HTTP / SSE 桥（UI 只做呈现） | 默认开（`workbench:false` 可关） | L1 |
| 安全 | `kernel/security` | 组长 | SSRF 守卫 / 服务端鉴权 / RBAC / 注入快照聚合 | 默认在位 | L1/L2 |
| 基础 | `kernel/util` | 跨组 | logger / arrayAt / runtimeLimits / workspaceGuard 等基础件 | 全组共用 | L1 |
| 基础 | `kernel/maintenance` | 组员 | 会话保留策略 / 临时产物清扫 / 会话目录单一事实源 | 宿主经 `./maintenance` 调用（serve 启动 / 周期维护 / `gc`） | L1 |

> 薄区诚实披露：`observability` 多数文件靠协议/观测用例间接覆盖（`cacheHitRateWatch` 有专项
> 断言、`traceSpanBuilder` 有专属判据；OTLP 导出器与 semconv 之外的文件仍无专属判据）；
> `transport` / `rpc` / `worker` 已有专属判据（`wsFrameConformance` 等 / `jsonRpcParse` /
> `workerRegistry`）。扩 observability 时先补判据。

### 7.3 认知概念 ↔ 实现落点

外部常问「核心内容里为什么没有 X」——逐条对账：

| 概念 | 落点 | 状态 |
| ---- | ---- | ---- |
| 需求 / 任务拆分 | workflow 工具族（`run_workflow` / `run_plan`）+ todo 端口 + subagent 编排 | 已通电 |
| 逻辑拆分 / 规划触发 | `core/planning/taskComplexityClassifier`（复杂任务强制首步 `todo_write` 2–6 条）+ `longHorizonCoordinator` | 已通电 |
| 执行 | `core/loop` + StepRunner + StepToolExecutor（审批/沙箱/计划态门禁贯穿） | 已通电（内核本体） |
| 记忆 | `adapters/memory`（长期记忆 / 事实图 / 间隔重复 / 时间衰减 / 加密）+ context 压缩；检索质量判据 `eval/longMemEval` 已迁回 | 已通电 |
| 语义准确度 | 内核立场：不承诺「生成时正确」，承诺「**可验证**」——`evidenceLedger` + `preCompletionChecklist` + 回执链；量化口径 `eval/` 已迁回（abMetrics / longMemEval / longTaskCatalog / tracePatchPlanner）；过程奖励 `evolution/logisticProcessReward` 已在位（门控） | 已通电 |
| subAgent | `kernel/subagent` 全套（编排 / 运行器 / 工具子集 / 工作树隔离） | 已通电 |
| 自定义能力拓展 | plugin 体系已迁回（`PluginStackAssembler`，`plugin.enabled` 门控 fail-closed）；短期经 `ToolPort` / `ExtraTool` / MCP 注入 | 已通电 |

### 7.4 迁移对照表（原项目 OmniHarness master ↔ 本仓）

五域随早期切仓进入过本仓，M4 孤儿清理时按「内核内部零消费」归档（tag `attic/2026-11-03`；
当时 `plugin` 的消费者全在应用侧，已随 M2 自有化到应用的 `src/host/kernel-compat/`）。
按本定位（中枢 = 完整能力集，§7.1）重裁如下（机检证据：
`src/kernel/context/experimentalPaths.ts`）：

| 域 | 原项目 master 形态 | 本仓现状 | 裁决 |
| -- | ------------------ | -------- | ---- |
| `kernel/plugin` | 34 文件 / 4,815 行：manifest 校验 / 权限门禁（fail-closed）/ 注册表与安装 / node:vm 沙箱 / 技能包 A–C 分级（packGrader + 静态扫描）/ worker 进程隔离 / HMAC 打包；**唯一被 apps 直接消费的域**（cli + server 共 12 文件） | ✅ 已迁回（M22）：31+8 文件归位，`pluginStack` 切片入 `ResolvedConfig` | ✅ 落地：`PluginStackAssembler` 配置缝（`plugin.enabled` 门控 + 权限白名单 denyAll 缺省）；应用侧 kernel-compat 拷贝可在应用升级时退役 |
| `kernel/eval` | 4 文件 / 1,242 行：`abMetrics`（A/B 口径 pass@k）/ `longMemEval`（LongMemEval-S 本地复核 recall@k·MRR，直连 LongTermMemoryPort）/ `longTaskCatalog`（20 fixture 机械验收）/ `tracePatchPlanner`（失败→补丁提案）；纯逻辑零 apps 消费，执行入口 `tools/eval` 在上游 | ✅ 已迁回（M22）：执行入口 `scripts/eval/longTasks.mjs` 已补（dry-run/自检/计划三模式） | ✅ 落地：判据 10 例；20 个合成 fixture 未随档幸存，待重建 |
| `kernel/media` | 20 文件 / 2,615 行：零依赖 GIF/PNG 解码编码 / ffprobe·ffmpeg 解析 / 帧采样，`viewMedia` 工具的地基 | ✅ 已迁回（M22）：53 文件全链归位（契约/栈/适配器/工具/config） | ✅ 落地：`MediaStack` 随 `SubagentPortSeed` 下行，`view_image`/`view_media` 恒注册（GIF 零外部依赖）；判据 5 例 |
| `kernel/spark` | 3 文件 / 604 行隐喻算子编排（九引擎周期调度） | 已删除（2026-11-04 在案） | **不迁**：作者自评 L0（命名级）、常量探针伪造能力涌现、resonantField 对照实测折负 0/40 |
| `kernel/genesis` | 10 文件 / 1,280 行隐喻数学（能耗幺半群 / 守恒账本 / 自适应元控制器 / 多模态桥） | 已删除（同案） | **不迁**：同上；`modalityPort` / `multimodalBridge` 若 media 迁移需要多模态对齐，可单独重评 |
