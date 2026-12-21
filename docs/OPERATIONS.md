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
文件加载器检查键名，直接传给 SDK 的未知字段仍可能被忽略，部署前应核对实际启用的审批、沙箱与预算。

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
