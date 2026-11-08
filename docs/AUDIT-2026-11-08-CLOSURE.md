# 2026-11-08 巡检闭环记录

> 对象：`@omniharness/kernel@0.1.0-alpha.16` 工作树（未发版）。
> 口径：每条「已修」必须能指到代码/文档 + 一条可执行判据；修不了的写清**为什么**与**谁阻塞**，
> 不把外部阻塞伪装成已闭环。

## 1. 一句话

本轮把巡检暴露的**仓库内可修项**全部收口：AG-UI 从「不可达」提升为 `./agui`，ACP/MCP v2/
Windows 原生沙箱补上专属判据，MCP 默认连接器改为「SDK 优先 / 手写回退」并完成 v2 迁移，
RFC3161 补 nonce/时间窗口/CRL/OCSP/CLI CMS，retention/witness quorum/counterparty binding 落到
`ReceiptPolicy`，ROADMAP/WIRING 的账实漂移逐条改正，并把章节标题状态纳入 `plan:check`。
仍有一项外部阻塞（npm 发布 / D90 外部反馈）不在本仓单方面闭环范围。

## 2. 逐项处置

| 巡检项 | 处置 | 判据 / 证据 |
| ------ | ---- | ----------- |
| AG-UI 整树从 335 个入口不可达（8 文件 / 约 1.65K 行） | 新增 `src/agui.ts` + `package.json#exports["./agui"]`；AG-UI 成为显式承诺面，不可达降到 6 文件 / 1,618 行 | `tests/contract/aguiServeWiring.test.ts`（5 例：健康检查 / 401 / 真实 SSE / 非回环绑定 fail-closed / 404）；`npm run wiring:check` |
| ACP 服务端/生命周期零专属判据 | 新增 `tests/unit/acpServer.test.ts`：initialize 能力声明 / new → prompt → cancel → close / 重复 close 幂等 / `session/delete` 未声明即 method-not-found / requireAuth 拒绝 | 4 例；`npm test` |
| `session/delete` 未实现 | **有意不声明**（ACP 能力位 `delete` 不写）；不实现持久化删除需要新的存储删除端口，属未来能力而非虚假承诺 | `acpServer.test.ts` 钉死「能力位无 delete + 调用回 -32601」 |
| MCP v2 客户端 `McpStatelessClient` 零直接判据 | 新增 `tests/unit/mcpStatelessClient.test.ts`：`server/discover` + 每请求 `_meta` / tools / MRTR 重试 / 无 inputHandler fail-closed / listen ack+通知+cancel / 关闭失败在途请求 / 错误响应 / 服务端反向请求 -32601 | 7 例；`npm test` |
| 默认 `mcpServers` 路径只用 SDK v1，手写回退未生效 | `McpServersBridge` 缺省连接器改为 `SdkPreferredMcpConnector`（SDK 优先，stdio 失败回落 `mcpConnector`，后者含 2026-07-28 无状态协商） | `sdkPreferredMcpConnector.test.ts` 既有 3 例 + `mcpServersWiring.test.ts`；WIRING §4 |
| MCP SDK v1 → v2 迁移 | 依赖切到 `@modelcontextprotocol/server@^2.4.0` + `client@^2.4.0`；`Client` 用 `versionNegotiation:mode=auto`、`McpServer.registerTool` 用 `z.object(shape)`、探针改为双包逐子路径实载；stdio serve 改 `server/stdio` | `mcpSdkAdapter` / `mcpServeWiring` / `mcpServersWiring` / `sdkPreferredMcpConnector` 共 25 例通过；`McpSdkProbe.check()` 真探测 4 模块 |
| Windows 原生沙箱无直接判据 / 真实 canary 仅 Linux | `WindowsNativeSandbox` 增加平台/定位器注入缝；新增 `tests/unit/windowsNativeSandbox.test.ts` 与 `sandboxCanary --real --windows-native` 真实探针；CI 新增 `windows-native-canary` job（构建 omni-cli 后跑真实越界写） | 4 例单测 + 本机真实 canary PASS（2 探针，omni-cli exit=0） |
| RFC3161 CRL/OCSP、nonce/时间精度、独立 CLI CMS 验签 | 新增 `Rfc3161Revocation`（CRL/OCSP 签名 + 有效期 + 序列号）、`expectedNonce`/`maxAgeMs`/未来偏移、`verifyReceipts --tsa-trust/--tsa-crl/--tsa-ocsp` | `rfc3161Revocation.test.ts`（5 例）、`rfc3161Verifier.test.ts`（18 例）、`verifyReceiptsCli.test.ts`（2 例） |
| retention / witness quorum / counterparty binding | `ReceiptPayload.retentionUntil` + `counterpartyBinding`、`ReceiptChainOptions.retentionDays`、`ReceiptPolicy`（过期/缺失、envelopeHash、不同 TSA 签名者 quorum） | `receiptPolicy.test.ts`（3 例）；`docs/RECEIPTS.md` §3 |
| 应用仓 re-vendor alpha.16 | `vendorKernel.mjs` 重建 alpha.16 tarball（含 native）→ 应用钉 `file:vendor/omniharness-kernel-0.1.0-alpha.16.tgz` → `npm ci` → `kernel:check`；跨仓检查：钉定 alpha.16 = 内核 alpha.16、286 导入全命中、extensions 影子 0 | 应用 commit `08fee01`；`node scripts/crossRepoCheck.mjs` OK |
| ROADMAP M22/M23 标题 `⏳` 与状态账 `✅` 矛盾 | 标题改为 `✅`；`planCheck` 新增「章节标题状态必须等于状态账」检查 + 变异用例 | `planCheck` 新门禁；`gateMutation.test.ts` 绕过#5 |
| WIRING 多处过期陈述 | 逐条改正：ACP 已有显式深路径；AG-UI 已提升；`sdkPreferredMcpConnector` 已回归且默认注入；`config.mcpServers` auth 已接线；`./*` 通配已删除；omniError 走显式深路径 | `npm run wiring:check`（头条数字/零入边落账）；`plan:check` |
| 全局覆盖率地板偏低 | 新判据后复测 61.09/73.63/72.92/61.09，地板从 58/58/73/71 提到 60/60/73/72 | `npm run coverage` |
| 测试规模文档 | README / BOUNDARY 从 237/1145 改为 243/1180 | `npm run doc:check` |

## 3. 仍不能在本仓闭环的（外部阻塞 / 诚实边界）

| 项 | 为什么不能闭环 | 触发条件 / 下一步 |
| -- | -------------- | ----------------- |
| `npm publish` + 外部反馈（D90） | 本机无 npm 凭据；`npm whoami` 未登录 | 有 `NPM_TOKEN` / 登录后发 alpha；D90 才可能从 0 变 1 |

## 4. 当前机检快照（2026-11-08 闭环后）

- `npm test`：**243 文件 / 1180 用例全绿**。
- 覆盖率：语句/行 **61.09%**、分支 **73.63%**、函数 **72.92%**（地板 60/60/73/72）。
- `reachability`：336 个显式入口、可达 143,825 行、不可达 **6 文件 / 1,618 行**（AG-UI 已可达）。
- `plan:check`：28 个里程碑 / 83 条判据账实一致。
- `wiring:check`：入口完整、零入边 38 条路径全部落账。
- `arch:check`：1,101 文件 / 0 环 / 0 跨层违规 / 入口 14 个。

> 复现：`npm run verify`（正常桌面/CI 环境）。本机 DSH 沙箱曾拦截 `spawnSync`/esbuild 的
> 子进程（EPERM）；在文件策略放开后已完整跑通上述门禁。
