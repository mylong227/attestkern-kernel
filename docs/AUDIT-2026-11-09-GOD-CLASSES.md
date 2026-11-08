# 上帝类巡检与重构（2026-11-09）

> 口径：TS AST 统计每个类的**类体行数 / 方法数 / 公开方法数 / 最大单方法行数**。
> 阈值（`npm run god:report`）= 类 ≤700 行、方法 ≤20、单方法 ≤150 行；超阈值只是**候选信号**，
> 不是硬门禁——先看职责是否真的混杂，再决定拆不拆。

## 1. 巡检结果（重构前 Top 12）

| 类 | 类体行 | 方法 | 公开 | 最大方法 | 主要混杂点 |
| -- | -----: | ---: | ---: | -------- | ---------- |
| `Rfc3161Verifier` | 966 | 21 | 1 | `verify` 404 | 解析 / 信任 / 签名 / 时间 / 吊销 / 结论构造 |
| `ContextCompactor` | 683 | 21 | 6 | `tryReuseState` 67 | 阈值预算 / 状态编解码 / 摘要 / 图像计量 |
| `AnthropicModel` | 647 | 16 | 2 | `handleEvent` 78 | 请求构造 / SSE 事件 / 错误映射 |
| `ConfigFactory` | 678 | 18 | 2 | `build` 102 | 模型 / 工具 / 记忆 / 缓存目录装配 |
| `ConfigError` | 557 | 23 | 21 | `validateMcpServers` 51 | 字段校验 / 域校验 / 归一化 / 环境层 / 合并 |
| `WorkflowRunner` | 620 | 15 | 3 | `schedule` 81 | DAG 调度 / 步骤执行 / 隔离 / 事件 |
| `McpHttpServer` | 595 | 17 | 2 | `handleListen` 63 | HTTP 生命周期 / JSON-RPC 分派 / SSE |
| `OpenAiCompatibleModel` | 567 | 16 | 2 | `handleStreamEvent` 79 | 请求 / SSE / 工具增量 / 错误 |
| `LongHorizonProtocol` | 587 | 25 | 11 | `ensure` 36 | 状态件 IO / 解析 / primer / 脚本 |
| `StepToolExecutor` | 602 | 15 | 11 | `runToolCall` 127 | 门禁 / 钩子 / 执行 / 结果后处理 |
| `CorpusIndexCache` | 697 | 18 | 8 | `revalidate` 68 | 快照构建 / 失效 / 重校验 |
| `GeminiModel` | 562 | 15 | 2 | `handleStreamEvent` 62 | 请求 / SSE / 错误 |

重复逻辑信号（优先于行数）：`String(String(x))` 冗余包装 **361 处 / 117 文件**（文案外置 codemod
的副产物）；`COMPACTION_MARKER` 在 `contextCompactor` 与 `projectSession` 各写一份。

## 2. 本轮已做

| 项 | 处置 | 效果 |
| -- | ---- | ---- |
| `ContextCompactor` 混入状态编解码 | 抽出 `CompactionStateCodec`（`compactionStateCodec.ts`，141 行）：djb2 前缀指纹 / 游标编解码 / toolCalls 身份缓存；`stepContextBuilder` 直接复用 | 压缩器 **825 → 704 行、21 → 16 方法**；状态编码不再依赖压缩编排 |
| 压缩标记两份字面量 | 新增 `contracts/ports/context/compactionMarker.ts` 单一来源；`contextAssembler` / `projectSession` 改引 | 删除 `projectSession` 的硬编码副本；改标记只改一处 |
| `Rfc3161Verifier.verify` 404 行 | 抽出 `checkNonce` / `checkTime` 两个阶段方法（各自返回结论或 `undefined`） | 最大方法 **404 → 321 行**；时间/nonce 规则可独立审阅 |
| `String(String(x))` 冗余 | AST 去重（`String(String(x))` → `String(x)`） | **361 处 / 117 文件**，模板参数可读性恢复 |
| 上帝类巡检不可复现 | 新增 `scripts/godClassReport.mjs` + `npm run god:report` | 任何时刻可重跑；超阈值会标 `[类>700 行]` 等 |

## 3. 仍超阈值（下一批候选，未在本轮硬拆）

| 类 | 为什么不本轮拆 |
| -- | -------------- |
| `Rfc3161Verifier` | 解析器（DER/CMS/TSTInfo）仍可独立成 `Rfc3161TokenParser`；本轮只做了低风险的阶段抽取，解析搬迁需逐字段比对，留给下一批 |
| `ConfigError` | 23 个静态方法分属「字段校验 / 域校验 / 归一化 / 层合并」四职责，拆分要同步 19 个消费文件；适合单独一项 |
| `WorkflowRunner` / `McpHttpServer` / 模型适配器族 | 都是「协议/线体编排」型大类：拆之前先补共享的请求/SSE 原语，否则只是把 god class 变成 god package |
| `LongHorizonProtocol` | 文件 IO / primer 渲染 / 脚本生成三层；状态件存储可抽 `LongHorizonStateStore`，下一批 |
| `StepToolExecutor` | `runToolCall` 127 行是热路径（门禁/钩子/执行/后处理），必须配更细的判据后再动 |

## 4. 机检

- `npm test`：**248 文件 / 1,199 用例全绿**（含 RFC3161 34 例、压缩/工作台/性能短路径判据）。
- `npm run god:report`：可复现 Top 列表与超阈值标记。
- `npm run verify`：typecheck ×2 / boundary / arch / style / maturity / wiring / build / coverage /
  doc / stress / api / view / plan / cross 全绿。
