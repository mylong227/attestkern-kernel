# 审计整改闭环报告（2026-11-07）

> 对象：2026-11-07 对 OmniKernel 的 15 项 P0 / 57 项 P1 / 约 85 项 P2 / 约 90 项 P3 审计清单。
> 口径：**每批改动 `npm run verify` 全绿后一个 conventional commit**；本文只登记已验证的事实，
> 无法在本仓验证的主张不进正文（降级到 §5「诚实边界」）。

## 1. 证据与提交

最终复核命令：`npm run verify`（typecheck ×2 → boundary → arch → maturity → wiring → test →
stress → build → api → view → plan），28 里程碑 / 83 判据账实一致。

| 批次 | 提交 | 范围 |
| ---- | ---- | ---- |
| P0 安全门禁与交付物 | `a2925c4` | sketch_write 写类登记、unshare 网络命名空间、Guardian 否定语义、工作台 Host 防线、审计包畸形载荷、浏览器进程树 |
| P0 浏览器 SSRF | `747626d` | `BrowserNavigationGuard`（协议白名单 + egress 异步复核）接入 CDP/Playwright |
| P0 主循环 | `7ecbc51` | 门禁异常补配对、失败不沉淀、resume 回填检索、阈值去静态 |
| P0 模型流 | `396fb64` | Anthropic 工具配对、五通路流完整性、SSE 帧解析 |
| 架构快照 | `6b90c9e` | `docs/ARCHITECTURE.md` 依赖快照刷新 |
| P1 安全硬化 | `12b0a0f` | scrypt 迁移、文本打码、发布者锚定、HMAC 台账、provenance fail-closed、PathBoundary、egress DNS、OAuth 守卫 |
| P1 配置/工具/生命周期 | `66ed5c6` | media 并发、seatbelt 缺省链、ReDoS/上限、errorCode、回执 flush、close 回收、stale-while-revalidate |
| P1 协议与账实 | `a045af4` | MCP 归属/反向请求、ACP/AG-UI system 通知、插件前缀与回收、GoalChecker、boundary/plan 脚本、技能与文档重写 |
| P2 去重与存储边界 | `1369dd7` | GENESIS/图片 token/裁决类型收敛、JsonFileKv 原型与键序、Vault 单飞、JSONL append、Zip/KDF、retry 监听器 |
| P2 契约类型债 | `1948d08` | ContentTrustTier、EventFactory.rollback、ImageContent/SandboxDecision 判别联合、evolutionRlvr 收敛、定价/推理单源 |
| P3 BOM/随机/HMAC | `b984206` | 18 文件去 BOM、`randomBytes`、`timingSafeEqual`、worktree 唯一目录、语料单飞、0600 账面 |
| P2 错误信息收敛 | `927432b` | `ErrorMessage.of`（12 个内核文件） |
| P2 会话列举 | `d68421f` | `StoragePort.listSessions`（Jsonl/Sqlite 对齐，工作台恢复 sqlite 历史） |
| P2 JSONL/LCS/定价/推理 | `0fa2625` | `JsonlBoundedLog`、`LcsTable`、`RoutePrice` 统一、`ReasoningEffort` 五处同源 |
| P2 签名/规范化 | `a8d210b` | `verifyMaterial` 收敛三处验签、`Canonical` 收敛（旁路摘要后因应用侧消费而恢复） |
| P2 定价与边界 | `a3c6d83` | 定价有限非负校验、Sqlite 能力边界、fileK 注释对齐 |
| P2 MCP schema | `23de51b` | `required` 元素校验、注入特征补全 |
| P3 悬空 JSDoc | `f6aa8d1` | 五处孤儿注释清理 |
| P2 字符级 LCS | `2887c66` | `textCharacterMerge` 第三份 LCS 收敛到 `LcsTable` |
| P2 静态门面 shim | `c1bf11b` | 删除 configBuilder/eigenspectrum/unifiedDiff/commandCanonicalizer 四处「静态门面→模块单例」别名 shim |
| P2 规范化与摘要 | `c1bf11b` | 插件 `CanonicalManifest` 收敛到 `Canonical.stableStringify`（字节 golden）；`DigestEquals` 常量时间比较覆盖台账/遥测/插件 HMAC |
| P2 错误信息全量 | `2385015` | 剩余 89 个文件的内联 `instanceof Error ? message : String()` 收敛到 `ErrorMessage.of` |
| P3 收尾 | `32a5511` | 18 段悬空 JSDoc 清理/归位、llamaCpp 命名说明、三处 0600 注释、最后一个 BOM（defaults/skills/README.md） |

## 2. P0（15）

全部闭环，均有可执行判据：工具名/MUTATING 一致性、审批白名单、Host 头/回环、unshare 探测、
审计包 `NOT_CANONICAL`、CDP/Playwright 导航 egress、门禁异常配对、失败结果不沉淀、
resume 检索回填、护栏阈值按调用、Anthropic 工具配对、五通路流完整性。

## 3. P1（57）

全部闭环或已按审计口径显式降级为「诚实边界」（见 §5）。覆盖：密码学（scrypt/AES-GCM/HMAC/
随机源/常量时间）、网络（egress DNS、OAuth、webhook 校验、重定向）、沙箱（四后端路径边界、
探测缓存、unshare 诚实标注）、工具边界（ReDoS、读长、`errorCode`、批量屏障）、生命周期
（回执 flush、pending 有界、停摆清理、插件回收）、协议（归属表、反向请求、通知可见性）、
账实（技能数据、文档数字、边界脚本）。

## 4. P2 / P3（分批，不声称逐条穷尽）

已收敛的重复实现：GENESIS、图片 token、裁决联合、错误信息提取（带方法体的 12 个文件 +
内联的 89 个文件）、有界 JSONL 三连、LCS 三份、签名验签三份、规范化序列化（插件清单）、
`DigestEquals` 常量时间摘要比较、定价单位、推理档位五处、MCP `required` 校验、会话列举、
旁路摘要（应用侧会话列表消费，已恢复）、四处静态门面别名 shim。

已修的边界/语义：JsonFileKv 原型污染与键序、CryptoVault 单飞、JSONL append TOCTOU、
Zip/KDF 越界、sdkClient NaN id、Retry 监听器、连接上限、长时程 stat、glob/grep 子树遍历、
单飞 maxBytes、定价 NaN、`SandboxDecision`/`ImageContent` 判别联合、`TodoStatus`、
`EventFactory.rollback`、Sqlite `listSessions`、旁路摘要保留（应用侧消费）。

P3：BOM 清除、`console.warn` 归零、Ed25519 随机源、worktree 目录隔离、HMAC 常量时间、
0600 仅 POSIX 的账面、孤儿 JSDoc 清理、`llamaCpp` 适配器命名说明（Ollama 协议 vs
llama.cpp OpenAI 兼容端）。

## 5. 诚实边界（不谎称已闭环）

1. **哈希口径不可回溯改**：遥测链与审计包的规范化顺序是既有历史的一部分，改为全局排序会让
   旧链不可验；因此只把「可安全替换的通用序列化」收敛到 `Canonical`/`Jcs`，其余保留并注明理由。
2. **protocolsSupport 21 符号上限**：协议层 3 处 `messageOf` 未并入 `ErrorMessage`，因为并入
   需扩大协议层对内核的感知面（支撑面判据会红）；这是刻意的边界，不是遗漏。
3. **SqliteStorage 不提供附件外置/归档**：类文档已如实标注，需要这些能力请用 `jsonl` 后端
   （`listSessions` 已两端对齐）。
4. **unshare 只隔离网络命名空间**，不能内核级限制写盘（文档已按实测改写）。
5. **浏览器导航守卫覆盖初始导航**，不覆盖页面内脚本发起的后续请求（纵深防御，不是硬边界）。
6. **ReDoS 预筛是启发式**：可拒绝明显嵌套量词，不能证明任意正则安全。
7. **语料缓存 `get()` 首次可能退化为 repo-map 缺失**（后台重建），`getAsync()` 冷启动已单飞。

## 6. 复跑指引

```bash
npm run verify            # 全门禁（约 5–6 分钟）
npx vitest run tests/unit/mcpToolMapper.test.ts tests/unit/routerPricingValidation.test.ts
npx vitest run tests/unit/jsonlBoundedLog.test.ts tests/unit/reasoningEfforts.test.ts
```
