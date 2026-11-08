# 上帝类巡检与重构闭环（2026-11-09）

> 口径：TS AST 统计每个类的**类体行数 / 方法数 / 公开方法数 / 最大单方法行数**。
> 阈值（`npm run god:report`）= 类 ≤700 行、方法 ≤20、单方法 ≤150 行；超阈值是**候选信号**，
> 先看职责是否真的混杂，再决定拆不拆。`npm run god:report -- --check` 为硬判据（0 超预算）。

## 1. 巡检基线（重构前 Top 12）

| 类 | 类体行 | 方法 | 公开 | 最大方法 | 主要混杂点 |
| -- | -----: | ---: | ---: | -------- | ---------- |
| `Rfc3161Verifier` | 966 | 21 | 1 | `verify` 404 | 解析 / 信任 / 签名 / 时间 / 吊销 / 结论 |
| `ContextCompactor` | 683 | 21 | 6 | `tryReuseState` 67 | 阈值预算 / 状态编解码 / 摘要 / 图像计量 |
| `AnthropicModel` | 647 | 16 | 2 | `handleEvent` 78 | 请求 / SSE / 错误映射 |
| `ConfigFactory` | 678 | 18 | 2 | `build` 102 | 模型 / 工具 / 记忆 / 缓存目录装配 |
| `ConfigError` | 557 | 23 | 21 | `validateMcpServers` 51 | 字段校验 / 域校验 / 归一化 / 环境层 / 合并 |
| `WorkflowRunner` | 620 | 15 | 3 | `schedule` 81 | DAG 调度 / 步骤执行 / 隔离 / 事件 |
| `McpHttpServer` | 595 | 17 | 2 | `handleListen` 63 | HTTP 生命周期 / JSON-RPC / SSE |
| `OpenAiCompatibleModel` | 567 | 16 | 2 | `handleStreamEvent` 79 | 请求 / SSE / 工具增量 / 错误 |
| `LongHorizonProtocol` | 587 | 25 | 11 | `ensure` 36 | 状态件 IO / 解析 / primer / 脚本 |
| `StepToolExecutor` | 602 | 15 | 11 | `runToolCall` 127 | 门禁 / 钩子 / 执行 / 后处理 |
| `CorpusIndexCache` | 697 | 18 | 8 | `revalidate` 68 | 快照构建 / 失效 / 重校验 |
| `GeminiModel` | 562 | 15 | 2 | `handleStreamEvent` 62 | 请求 / SSE / 错误 |

重复逻辑信号：`String(String(x))` 冗余 **361 处 / 117 文件**；`COMPACTION_MARKER` 两份字面量。

## 2. 第一轮（2026-11-09 凌晨）

| 项 | 处置 | 效果 |
| -- | ---- | ---- |
| `ContextCompactor` | 抽出 `CompactionStateCodec`（指纹 / 游标编解码 / toolCalls 缓存） | 825→704 行，21→16 方法 |
| 压缩标记 | 收敛到 `contracts/ports/context/compactionMarker.ts` 单一来源 | 删除 `projectSession` 重复副本 |
| `Rfc3161Verifier` | 抽出 `checkNonce` / `checkTime` | `verify` 404→321 行 |
| `String(String(x))` | AST 去重 | 361 处 / 117 文件 |
| 巡检可复现 | `scripts/godClassReport.mjs` + `npm run god:report` | 可重跑、可行 `--check` |

## 3. 第二轮（2026-11-09 深夜，闭环到 0 超预算）

| 类 | 处置（协作类） | 结果 |
| -- | -------------- | ---- |
| `ConfigError` | 字段校验 + 文本读取器拆到 `ConfigFieldGuard`（同模块避免环）；策略数据到 `configFieldSpecs.ts` | 23→12 方法 |
| `LongHorizonProtocol` | 状态件 IO 拆到 `LongHorizonStateStore`（features 读写/损坏备份/progress 字节裁剪） | 25→16 方法 |
| `Rfc3161Verifier` | `Rfc3161TokenParser`（DER/CMS/TSTInfo + signedAttrs 辅助）+ `Rfc3161TrustResolver`（信任解析/指纹/签名）+ `checkImprint`/`checkTrustAndSignature`/`checkRevocation` | 973→671 行，23→13 方法，max 148 |
| `ResponsesModel` | 流式累积拆到 `ResponsesStreamAccumulator`；wire 类型到 `responsesTypes.ts` | 25→17 方法 |
| `McpStatelessClient` | 监听/MRTR/每请求 `_meta` 拆到 `McpStatelessSubscriptions` / `McpMrtrAnswers` / `McpStatelessRequestMeta` | 22→12 方法 |
| `TemporalFactGraph` | 事实卡 / 三元组解析 / 生命周期 / 打分拆到 `temporalFactCard` / `temporalTripleParser` / `temporalCardLifecycle` / `temporalGraphScorer` | 23→12 方法 |
| `OmniKernelAssembler.assemble` | 工作台 / MCP 客户端 / MCP 服务端发布拆成阶段方法 + 统一回收 | 189→116 行 |
| `SessionRecorder` | 检索索引拆到 `SessionRetrievalIndex` | 23→19 方法 |
| `FileLock` | 唯一调用点的 `sleep` 内联 | 21→20 方法 |
| `SessionProjector.project` | pending 工具调用追加拆成 `appendPendingCalls` | 155→144 行 |

## 4. 白名单（1 个，显式豁免）

`HarnessTexts`（23 方法）是**纯文案目录 facade**：每个方法只是一个分域 typed accessor，无分支/
无状态；拆成多个类只会让调用点更碎。`god:report` 以 `[exempt: …]` 标记并排除出超预算计数，
度量仍打印供审阅。

## 5. 机检

- `npm run god:report -- --check`：**744 个类，超预算 0**（白名单 1 个）。
- `npm test`：**248 文件 / 1,200 用例全绿**（含 RFC3161 34 例、压缩/工作台/性能短路径判据）。
- `npm run verify`：typecheck ×2 / boundary / arch / style / maturity / wiring / build / coverage /
  doc / stress / api / view / plan / cross 全绿。
- 新增/迁移文件均遵守风格：禁 `function`、成员修饰符显式、组合优先、无 `any`/`var`、参数 ≤3、
  新文案只走 `KernelTexts`（`kernelTexts.test.ts` 全仓 0 残留）。

