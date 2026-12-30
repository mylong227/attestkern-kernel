# 运维与嵌入（OPERATIONS）

从[模块手册](modules/README.md)定位负责模块、配置和定向测试。启动路径见[架构](ARCHITECTURE.md)，错误与取消见 [API](API.md#6-错误与取消)。

MCP 生产连接固定到官方 `2026-07-28`，发现失败直接拒绝；`ATTESTKERN_MCP_PROTOCOL`
只接受该版本或省略，旧版与 `auto/legacy` 配置不再回退。SDK 和原生客户端共享
工具对话与异步任务驱动，task 输入随会话存档恢复，不会重复提交原工具请求。
服务端也只开放 2026-07-28。SDK 2.5 必须经 `serveStdio` 或 `createMcpHandler`
启用现代协议，并设置 `legacy: 'reject'`。

## 1 运行要求

- Node ≥ 22.14。选用 SQLite 时加载 `node:sqlite`，缺模块会报错。可选件缺失时，`capabilities()` 报告降级状态。
- 平台：沙箱按 Linux Landlock → Windows 原生（`attestkern-cli`/`ATTESTKERN_CLI_BIN`）→ macOS seatbelt 探测，都无则非 strict 落 `PolicySandbox`+warn（非隔离）、`ATTESTKERN_SANDBOX_STRICT=1` 启动失败；原子写唯一临时文件+rename（Windows EPERM 重试）；0600 仅 POSIX 可靠；归属判定用 realpath。

## 2 配置体系

从 `AttestKernel.create` 启动时，`ConfigSnapshotComposer` 组合已登记的模型访问和费用预算切片，再交给 `ConfigFactory` 装配。
查看 [API 配置表](API.md#4-配置)核对可写字段、派生字段及切片约束。排查配置时先区分文件输入与 JavaScript 宿主的 `config`。
文件加载器校验文件键名。SDK 的 `config` 由 `AttestConfigInput` 检查，未知键和不可枚举键会引发 `ConfigError`。顶层宿主参数、文件字段和环境变量各有接收范围，不能互换。部署前应核对实际启用的审批、沙箱与预算。

- `attestkern.json` 按用途分段，字段规格由 `configFieldSpecs.ts` 管理。`ConfigFile.load` 展平为内部 `FileConfig`，`save` 写嵌套结构。旧扁平键仍可读。需要迁移时，`npm run config:migrate` 会先备份用户级文件再转换。
- 文件配置遇到未知键、类型错误、非法枚举或跨字段冲突时抛出 `ConfigError`。用 `ConfigError.knownConfigKeys()` 核对合法键。合并时递归处理普通对象，数组和标量整体替换，合并后再次验证。
- 优先级：嵌入方 显式注入 > 宿主加载的配置文件 > env 兜底 > `defaults/*.json`；`loadLayered` 内部 用户级 → 项目级 → profile → `bundle-patches` → `ATTESTKERN_*` env（层内最高）。
- 信任：项目配置、工作区内 profile、bundle 补丁是工作区输入；未信任只应用 `SAFE_KEYS`，权威键记入 `ignored`；`auto`/`passthrough` 这类降权值只能命令行给；信任存 `~/.attestkern/trust.json`（realpath + 指纹，改动需重授）。
- 凭据：显式配置（`apiKey`/`providerKeys`，Windows 可 DPAPI）> env（`ATTESTKERN_API_KEY`、厂商 `<ID>_API_KEY`）> vault（`CryptoVault` AES-256-GCM / `EnvVault`）；`hydrateEnv` 只补未设置项，vault 读不动即抛。

| 域 | 入口 | 默认 |
| --- | --- | --- |
| 模型 | `model`（实例或 `'厂商id[:模型]'`） | `MockModel`+warn；重试 3 次、熔断开；端点兜底 `endpoints.json` |
| 存储 | `storage`/`storageAdapter` | `AttestKernel.create()` 为 `MemoryStorage`；显式选择 `memory/jsonl/sqlite` 或注入加密适配器 |
| 审批 | `approvals` | `DenyApproval`；文件枚举 `auto/deny/rules/guardian/ask/plan` |
| 沙箱 | `sandbox`/`elevatedSandbox` | 探测 OS 级，无则仅使用路径策略并禁用命令；提权缺省不可 |
| 上下文窗口 | `ATTESTKERN_CONTEXT_WINDOW` | 模型名目录 > 128k（容量分母） |
| 压缩 | `compactionMaxTokens`/`compactionKeepRecent` | 0.8×窗口（显式才钉死）、保留 6、确定性收缩开 |
| 检索 | repo-map/暴露/历史 | repo-map 开、暴露 `plan`、`retrievalContext`/`semanticRecall` 关（BM25-only） |
| 记忆 | 长期记忆 | 显式存取使用 `.attestkern/longterm/memory.jsonl`；自动蒸馏用 `memoryConsolidate: true` 开启 |
| 出口代理 | `config.ssrfPolicy.networkEgress` | 每次启动随机认证令牌，标准代理环境变量下发；`idleTimeoutMs` 为 socket 空闲超时，默认 15000 毫秒，0 禁用；长轮询/SSE 按需增大或关闭 |
| 回执 | `receipts` | 开、Ed25519、`toolCalls` 开；`persist`/`certificates` 关 |
| 工作台 | `workbench` | **缺省不启动（opt-in）**：`AttestKernel.create()` 只有传 `workbench: true` 或选项对象才回环监听；`capabilities().workbench` 缺省为 `undefined`。开启后默认 `127.0.0.1:0`，非回环须配置令牌和 `authorizeSession`，使用请求头或 Cookie 鉴权 |
| telemetry | `telemetry` | 关；开则 `.attestkern/telemetry/runtime-telemetry.log` |
| MCP | `mcpServers`/`mcpServe` | 客户端零连接；服务端关（`/mcp`、1 MiB、读 10s） |

## 3 会话与存储布局

默认会话和未指定路径的长期记忆只保存在内存。会话加密可从 `/adapters` 注入
`new EncryptedStorage(new JsonlStorage(dir), codec)`，`codec` 可用 `AesGcmTextCodec`。
备份数据与密钥、先试解密再迁移；旧明文读取需显式授权。`SessionGc` 管理会话/附件保留；
长期记忆 `maxFacts` 控容量、`expiresAt` 控召回，`tombstone(id)` 保留正文并停止召回，`delete(id)` 从当前记忆文件删除该记录。
物理删除、快照、spill、回执及备份保留期由宿主统一执行。

`<ws>/.attestkern/`：`sessions/`（`<encoded id>.jsonl`、`.jsonl.summary.json`、`attachments/<sha256>.<ext>`、`archive/`）、`tasks/<slug>/`、`graph-runs/`（`.jsonl`+`.lock`）、`spill/`、`longterm/`、`receipts/`、`telemetry/`、`audit-bundles/`；文件快照 `<ws>/.attestkern-checkpoints/`。归属根 `~/.attestkern/`（`ATTESTKERN_HOME` 搬盘）：`sessions/`（`ATTESTKERN_SESSIONS_DIR` 覆盖）、`tmp/`（`ATTESTKERN_TMP_DIR`）、`trust.json`、`vault.key`、`mcp-tokens.json`、`serve-*.pid`。嵌入落工作区、CLI/serve 落用户级，统一走 `SessionStorageLocation`。

- 回合：同步预留 → 加载历史 → 增量落盘（200ms）→ 反登记 → flush。JSONL/SQLite 前缀冲突保留原历史，结果报告持久化失败。
- 检查点每 20 步自动（纯事件）；显式 `checkpoint` 另抓文件快照（≤20 份、≤256 MiB、≤50 label）；回滚 文件→事件→内存回卷，条数不符即拒；rewind 须同步内存日志、检索索引、压缩游标、persister。
- `resume` 同 id（空 prompt = 崩溃恢复）；`fork` 复制历史到新 id。
- **R1 挂起回合**：`ATTESTKERN_APPROVAL_SUSPEND=1` 时审批等待超时不再 deny，回合以 `interrupted:true + pendingRequests` 收尾并落 `turn_interrupted` 事件（含 `resumeToken`/`payloadDigest`）。宿主持久化该结果后任意时刻调 `resumeSuspended(sessionId, commands)` 注入 approve/deny/override：deny 补失败结果、approve/override 以新 callId 重走门禁链；跨进程恢复要求持久 StoragePort（内存存储仅进程内）。
- `close()` 幂等：cancel('shutdown') → drain（10s，`drainTimeoutMs`）→ MCP 两侧 → 插件 worker → LSP → 回执/事件 flush → 工作台；超时只 warn；closed 后 `runTask` 抛错。
- **R2 出口代理**：`ATTESTKERN_EGRESS_PROXY=1` 启动 127.0.0.1 白名单代理，主机/端口读 `ATTESTKERN_EGRESS_ALLOW_HOSTS` / `ATTESTKERN_EGRESS_ALLOW_PORTS`，与 EgressPolicy 同源。shell/shell_interactive 注入 `HTTPS_PROXY/HTTP_PROXY`；环境变量不提供 OS 级强制路由。CONNECT 透明转发，不终止 TLS；凭证只在绝对 URI 转发时按精确主机注入，需凭证的目标拒绝 CONNECT。白名单未命中返回 403，启动失败整体失败。

## 4 可观测性

- 事件流 append-only、`seq` 可回放；SSE `GET /api/sessions/:id/events`（回放+实时，`Last-Event-ID`/首次 `?from=`、15s 心跳、8 MiB 积压断开）。
- 日志 JSON 行写 stderr（stdout 只留答案），`ATTESTKERN_LOG_LEVEL` 缺省 info；`traceId` 随异步上下文传播，可注入 `X-Trace-Id`。
- `runtime.telemetry` JSONL + 哈希链 `SHA256(prev‖canonical)`，重启续链；`verify()` 报 `brokenAt`（`TELEMETRY_CHAIN_BROKEN`）。
- OTLP：`OTEL_EXPORTER_OTLP_ENDPOINT` 设了才包 span。
- `diagnostics()` 七分区（absent≠degraded）；context 含缓存读数（`prefixReuseRatio`/`cachedPromptTokens`/`gapMs`，告警 `ATTESTKERN_CACHE_HIT_WARN` 50）与工具结果预算（`spilled*` 字节、`trimmed*`/`snipped*` 字符，spill 与 trim 不叠加）。

```bash
node --version
curl -s http://127.0.0.1:<port>/health
curl -sN "http://127.0.0.1:<port>/api/sessions/<id>/events?token=<t>&from=0"
```

按 msg 定位：`model.http.error`、`model.context_overflow.recovering`、`session.persist.failed`、`sandbox.default.fallback_policy`、`plugin.load.failed`。

## 5 常见故障与处置

同一次调用先按 `sessionId` 和 `callId` 关联事件。审批或沙箱出错时检查 `tool_result.errorCode` 与拒绝原因，
不要通过开启全放行审批重试。工具超时先确认执行端已响应取消，再核对是否有部分写入，避免重复执行。

| 症状 | 判据 | 动作 |
| --- | --- | --- |
| 模型 401/403 | `model.http.error` 带 `status`，`retryable=false` | 查凭据链（env→vault→DPAPI）；确认 `baseUrl` 未被未信任工作区改道 |
| 模型限流或服务不可用 | 查看 `status`、`retryable` 与 `Retry-After` | 核对 `modelRetryMaxAttempts` 和本次实际尝试次数，再检查熔断 `retryAfterMs`、并发量与 `fallbackModel` |
| 上下文超限 | 400 且响应体含 prompt too long / context_length | 已压缩重试一次；再失败收紧 `compactionKeepRecent`、核对 `ATTESTKERN_CONTEXT_WINDOW`、拆任务 |
| 沙箱拒绝 | 工具结果含 `[category] 原因`；`capabilities().sandbox` 为 `PolicySandbox` 即非隔离 | 注入更严档；放行走 `elevatedSandbox`+`escalation` 白名单；CI 用 strict 模式 |
| 审批挂起 | 事件停在审批 request（无 answer） | 核对 `approvals` 与工作台应答链路。`RuleApproval` 命中 `ask` 但没有 `askHandler` 时直接拒绝 |
| 回执链坏/丢钥 | 启动抛 `SIGNATURE_INVALID@seq`/`CHAIN_BREAK@seq`，或「有签名历史但密钥缺失」 | 别删档；用 `trust.json` 离线复核；丢钥只能换 `issuerId` 重建 |
| 存储 ENOSPC | `session.persist.failed` warn、`append` 回退全量 | 先 `MaintenanceRunner.run({dryRun:true})`；扩盘或 `ATTESTKERN_HOME` 搬盘 |
| 工作台端口占用 | `listen` 抛 EADDRINUSE，装配失败并回收 | 用 `port: 0`，读 `capabilities().workbench.url` |
| MCP 连接失败 | `bridge.results()` 带 error，`mcp.tools` 偏少 | 核对 `command`/`url` 二选一、`env` 仅 stdio、`ATTESTKERN_MCP_ALLOWLIST` |
| 插件加载失败 | `plugin.load.failed` warn；`pluginStack=false` 即未开 | 查 `plugin.dir`/manifest/权限白名单；远程需 `ATTESTKERN_ALLOW_REMOTE_PLUGINS=1` |

## 6 维护与回收

- `@attestkern/kernel/maintenance` 导出 `SessionStorageLocation`/`SessionGc`/`TmpSweep`/`ServeInstance`/`MaintenanceRunner`；`run()` 一次做四件：扫 `tmp/` 与 OS Temp（本仓前缀且超龄）、清陈旧 serve pid、会话保留、清半截临时文件；全 best-effort。
- 会话保留：`keepNewest` 保护的最近 50 组不删，其余按 90 天与 4 GiB 淘汰（归档优先），孤儿附件按引用集 + 年龄删；层级 显式选项 > `limits.maintenance` > `ATTESTKERN_GC_*` > `defaults`；`ATTESTKERN_MAINTENANCE=off` 全关、`dryRun` 只报、周期 6h。
- 回收：`close()` 覆盖 MCP 两侧、插件 worker、LSP、回执/事件 flush、工作台；浏览器工具自带 `close()` 与空闲自动关闭（`idleCloseMs` 180s），内核不代调。

## 7 嵌入方检查清单

- [ ] fail-closed 默认：不注入审批 ⇒ 全拒；不注入沙箱 ⇒ 探测，探测不到是黑名单而非隔离（strict 让缺失即失败）；不注入模型 ⇒ `MockModel`+warn；工作台缺省不启动（opt-in）。
- [ ] 显式注入真实模型、审批、沙箱，用 `capabilities().securityPosture` 核对**生效值**而非配置。
- [ ] `receipts: { persist: true }`（收证再加 `certificates`）：私钥 0600、与 `trust.json` 一起备份、导出前 `flush()`。
- [ ] 工作台非回环绑定必须给 token、SSE 用 `?token=`、`corsOrigin` 别写 `*`。
- [ ] 多会话隔离：不同 `sessionId` 并发；`cancel` 传 `sessionId`（缺省取消全部）；`eventsOf` 读内存、`replay` 才广播。
- [ ] 升级前 `npm run verify` 全绿，发布前加 `clean:tsc` 与 `npm pack`。

## 8 验证、审查与交付

### 宿主接线

以下片段中的 `sandbox`、`reporter` 和 `approvals` 均由可信宿主提供。只读查询不会调用模型或启动测试。宿主应单独核对审批策略，避免将就绪状态解释为已授权。

```ts
const kernel = await AttestKernel.create({
  workspaceRoot, model, storage, sandbox, approvals,
  minimumIsolation: { trust: 'unknown', policyVersion: 'org-v1', required: [] },
  config: { selfVerify: { enabled: true, command: 'node --test', reporter } },
})
try {
  const readiness = kernel.capabilities().readiness
  const plan = kernel.planVerification(['packages/ui/src/button.ts'])
  // 宿主单独审阅 plan.checks 和 plan.gaps。此处不会调度计划中的命令。
  const result = await kernel.runTask(prompt)
  const report = kernel.deliveryReport(result, { verification: true, review: true })
} finally {
  await kernel.close()
}
```

- `minimumIsolation` 是 SDK 顶层输入。未提供时保留后端选择，按未知信任策略 `workspace-unknown-v1` 要求四项证明。启动后仍能读取能力状态，无证明时拒绝执行命令，`readiness.commands` 返回 `policy-denied`。SDK 顶层拼错或未知参数在启动时拒绝。显式声明 `unknown` 或 `untrusted` 要求读范围、写范围、网络出口、子进程四项证据全部成立，即使 `required` 为空。声明 `trusted` 时按指定项检查，即使 `required: []` 也必须提供有效的命令包装器和同版本后端证明。普通和提权沙箱分别接受检查。后端负责提供绑定根目录、平台、后端、策略版本与到期时间的证明，缺证拒绝。当前内置后端没有提供这套完整证明。迁移时需由宿主接入能独立核验隔离的后端并做平台实测，禁止用固定的成功值代替观测。
- `config.selfVerify.reporter` 只接受宿主端口。每次授权运行单独调用 `begin`，按 `attemptId`、会话、根目录和命令摘要绑定独立计数源。只在确认该次运行完整结束后由 `read()` 提供 `{ total, passed, failed, coveredPaths }`，无法确认时返回 `undefined`，结束调用 `close()`。禁止把模型输出或合并日志当作独立计数。仅有退出码 0、零用例、冲突汇总、截断或缩小范围都不足以证明完整通过。
- `planVerification` 返回待授权的命令和相对目录。显式命令优先，路径不安全、包管理器冲突、共享输入或证据不足会留下缺项。建议可能包含配置中的命令原文，只向授权宿主展示。计划中的 `planId` 绑定检查目录、命令、来源、路径与缺项。收尾时对账实际改动和命令尝试，发现漏跑、共享输入或目录不符时不得认定通过。单文件和多文件改动都需要独立报告返回实际覆盖的工作区相对路径 `coveredPaths`。必须与计划匹配，不能将计划路径直接复制为实测覆盖。尝试和计划一经绑定不得换绑。仅有计数时，严格验证会返回证据不足。回合内的自动检查只核对本次受控命令。多包检查由受信宿主通过 `kernel.verification.execute` 显式执行，逐目录授权，不自动安装依赖或改写锁文件。多项必跑计划缺少结果时会拒绝通过。
- `verification` 标注命令、计数与工作树观测范围。`review` 标注补丁摘要、覆盖、严重度和审查端口。共享端口也使用独立上下文，独立端口不保证远端模型不同。Git 根目录的观测范围为已跟踪文件与未忽略的新文件，前后复核清单。忽略路径若在提交的改动清单中，无法证明其后像时拒绝完整审查。非 Git 工程按目录有界遍历。版本使用分块散列并限制总字节，恢复快照仍保留单文件上限。根依赖目录优先采集安装器清单，缺少标记时有界遍历。清单无法检测保留安装记录的依赖正文篡改。超限、链接、身份无法核对或读取期间变化时降级。报告只描述返回时的观测，不能证明未保存缓冲区或之后的文件状态。

- `turn_verification` 记录回合标识、结束阶段、写入前后摘要、验证、审查与隔离策略版本。审查被截断、过滤、仍有待执行工具调用或结束原因未知时，严格交付拒绝。旧模型端口允许省略结束原因。首次阻断后，补丁和版本均变化时可再审一次。
- 每次受控验证先在 `verification_budget:<会话摘要>` 写入预占，再结算。按 `turnId`、`attemptId`、序号和余额对账。预占未结算时不自动重发，也不能据此认定进程已经启动。维护时先核对原执行器的结果，不要清空整份预算。存储需要会话锁。内置的内存、JSONL、SQLite 会话列表会过滤内部键，内存存储在进程退出时丢失。审计导出只提供回合摘要，重建每次尝试还需保留预算记录。持久化失败或进程被强制结束可能导致记录不全，应按未知处理。
- 写后检查、回合末检查、长任务额外命令、子任务及已启用的候选代码评估按所属会话共用次数及冷却期。额外命令单独判定结果，不能替代主验证的覆盖证明。长任务参数应经宿主提供，初始化脚本不再展开自定义命令。候选评估沿用宿主审批和隔离，缺少归属或授权时不能据此晋升。隔离证明在包装后和实际启动前复核。
- 长任务检查按会话、回合、计划、命令和文件版本复用。写入改变版本后若还剩额度，主检查与额外检查都要取得新结果。未改文件的回合末闸门只核对历史失败和待对账记录，不派发命令。过期结果不能进入下游。验证反馈仅展示固定命令名、退出状态、错误类别和本次写入已知目标的位置。自定义命令、子进程原文、异常文本不进入自动反馈。新写入的 `features.json` 不含验证命令。升级前的清单、脚本和历史不会批量清理，宿主应单独检查留存。
- 工作流、SDK 与协议共用完成判据。宿主应明确返回 `persisted: true`。写步骤的应答丢失时由 `reconcile` 核对同一幂等键，只有确认原写入没有生效才返回 `'retry'`。缺少版本证明时不能直接复用历史成功。重叠写入串行执行。需要自动回滚的绑定应通过 `execute` 第四个参数 `recordWrite({ path, before, after })` 报告实际落盘前后的 SHA-256，文件缺失记为 `null`。任一冲突均保留现场。
- 工作流中明确失败或中止的写步骤可按 `rollbackOnFailure` 条件恢复，挂起或保存失败时保留现场。内置执行路径将自动备份纳入恢复和并发判断。自定义绑定必须声明实际写集并报告每次文件变更。调度前会检查路径别名和文件身份，无法确认独立时串行执行。不要在运行中从外部切换目录联接。
- 后台例程在派发、续租和提交时核对配置与租约。停用或修改排队中的任务会撤销原认领。已派发的执行可能已产生外部效果，先对账再决定是否重派。
- 隔离工作流在 Git 仓库根运行。父树有未提交改动时，未提供 `verifyIntegration(repoRoot, paths)` 会拒绝应用并保留补丁。提供回调后，在父树应用补丁再验收，仅在回调明确通过且父树版本稳定时成功。验收失败会保留已应用内容、补丁和失败上下文，先核对父树再决定如何继续。无回调的干净父树必须与已验证候选版本一致。

### 失败时的处理

构建后运行 `node examples/ci.mjs` 可检查离线模拟链路。加 `--strict` 时因为没有真实测试证据应退出 10。正式接入使用独占内核实例运行 `new CiHost(kernel).run(prompt, { strict: true, signal })`，由示例关闭实例。标准输出为逐行 JSON，诊断走标准错误。若缺结束行，先按会话号查存储和副作用记录，避免重复派发。

| 退出码 | 含义 | 下一步 |
|---|---|---|
| 0 | 满足所选交付条件 | 另行核对所需检查范围、证书和发布条件 |
| 10 | 证据缺失、过期或未完成 | 查 `reasons`，对最终版本补齐缺项 |
| 20 | 检查失败或存在阻断发现 | 复核失败，再修复并按预算复验 |
| 30 | 验证被拒绝 | 核对审批和隔离证据 |
| 40 | 取消或挂起 | 检查待决请求与已有执行记录 |
| 50 | 保存、传输或收尾待核对 | 用原会话号对账，避免重发 |
| 60 | 示例参数、宿主或协议错误 | 检查参数、安装和契约版本 |

### 回放和回滚

`await kernel.previewRollback(sessionId, label)` 返回历史关系、待恢复日志、文件动作及可用的确认标识。预览不修改工作区或历史，`automaticRestore` 始终为 `false`。出现 `conflict`、`skipped`、缺少写入归属或有待恢复日志时，先保留现场并核对。缺少原始工作区身份的旧快照需重新打点。历史步骤的 `historicalEvidence` 只解释旧执行。

内置写入保留第一份 `<文件>.bak`，不覆盖已有备份。备份使用同目录临时文件和硬链接独占创建，不支持该操作时写入会失败。工具只为自己新建的备份记录摘要，不将其计为源码覆盖。用户修改了备份时保留现场。异常回合尽量保存写入凭据，无法确认范围时预览返回 `coverage: unavailable`。写入 Git 忽略且快照未覆盖的文件时会报告冲突。上述两种情况都拒绝联合回退。

文件变更的确认由受信宿主通过维护入口的 `CheckpointManager` 完成。使用同一个管理器，先 `const view = await manager.preview(sessionId, label)`。核对文件和历史，取得用户确认后，若有 `view.previewId` 才调用 `await manager.rollback(sessionId, label, view.previewId)`。确认沿用默认审批时限 5 分钟，一次消费，重新预览会使前一次失效。绑定原会话、历史、快照、文件内容及身份、工作区和暂存区。宿主负责用户鉴权，不能把确认标识交给模型自行批准。只存事件的检查点不恢复文件。提交后若内存同步失败，保留日志并调用 `await manager.recover(sessionId)`，同步成功才清除日志。

### 配对评测

`npm run eval:compare -- --paired scripts/eval/fixtures/paired-controls.json` 仅演示统计规则。题目、运行条件和轮次固定，缺失首轮时不以第二轮补位。缺运行或缺费用时单位成功成本留空。样例数据不代表任何产品的实测效果。

普通配对命令的 `mode` 为 `statistics-only`，即使退出码为零也不代表整轮验收通过。
`firstAttempt` 按题统计首轮，`allRepetitions` 按任务与轮次组成的配对统计，分别列出未提交、缺报和跳过。
每对只记一次，任一侧缺报时优先记为缺报。全轮齐备后才按题内均值计算 `meanTaskDelta`。
`releaseEligible` 仅代表输入满足评测条件。只有严格命令核对独立批准摘要且所有验收条件成立时，
`releaseAuthorized` 才为真，发布消费者还须确认真实进程退出码为零。

每次尝试可携带 `projectChecks`，取值为 `pass`、`fail` 或 `not-run`。统计器区分项目检查与任务裁决，内部通过仍可能出现外部失败。若要同时要求左侧候选通过，执行 `npm run eval:compare -- --paired <文件> --require-left --approved-sha256 <独立验收方提供的文件摘要>`。控制组、缺少项目检查、任务失败及安全否决都不会放行。旧版 `--receipts` 不接收此参数。强制验收时缺少摘要、摘要不匹配、任一侧缺计划轮次或存在跳过的必要检查都会拒绝。对照组已有失败也不能掩盖缺测。摘要通过受信渠道另行取得，只证明文件与指定输入一致，来源和裁决独立性仍须由宿主确认。配对区间使用每题首轮取值在 [-1, 1] 的差值和 Hoeffding 界，按题间独立假设报告 95% 保守区间，缺题不输出。缺失整行的费用和令牌也计入未知。

选填的 `timeline` 包含 `coldStartMs`、`sessionReadyMs`、`firstOutputMs`、`firstEditMs`、`verifiedMs` 与 `peakRssBytes`。时间均从本次尝试起点算起，不能超过 `durationMs`。没有观测值的项传 `null`。分位数按最近秩统计已观测样本，包含失败与超时。各阶段的 `n` 可能不同，小样本不宜作趋势判断。
