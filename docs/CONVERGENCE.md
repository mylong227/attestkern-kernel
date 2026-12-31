# 收敛基线

运行 `npm run drift:check` 查看当前实测值、上限和超限项。风险指标由 `defaults/convergence-budget.json` 管理，只降不升。源码、脚本与文档体量仅供观察，不参与失败判定或预算写回。旧版迁移台账与额度说明见 [ADR-005](adr/ADR-005-gates-tests-and-budget-migration.md)。

## 结构约束

- 工具调用经 `StepToolExecutor`，非工具副作用经 `EffectExecutor`。审批、沙箱、取消和审计不能被绕开。
- `SessionStateStore` 保存跨回合状态，`TurnPolicy` 管理单个回合的步数、预算与限制。生命周期见[架构](ARCHITECTURE.md)。
- 配置按字段确定唯一校验方，已迁入切片的字段由切片负责。配置表由源码生成，`npm run config:consumer:check` 校验消费者。
- 行为变更需要契约和失败场景验证。按[模块手册](modules/README.md)查找对应测试。

## 模块责任与依赖基线

依赖方向见 [ADR-001](adr/ADR-001-module-map-and-core-isolation.md)。`npm run arch:check` 检查文件和模块的循环依赖，包括类型引用。按[模块依赖矩阵](ARCHITECTURE.md#模块依赖矩阵)核对当前引用，按[扫描规则](../scripts/lib/moduleDependencyMatrix.ts)确定文件归属。

| 模块 | 主责岗位 | 复核范围 |
| --- | --- | --- |
| [基础层](modules/foundation.md) `foundation` | 基础原语维护者 | 纯计算与值类型，只能依赖基础层 |
| [回合执行](modules/runtime-core.md) `runtime-core` | 运行时维护者 | 会话、回合、单步端口与取消 |
| [模型访问](modules/model-access.md) `model-access` | 模型接入维护者 | 模型注册、协议编解码、传输和计费 |
| [工具执行](modules/tools.md) `tools` | 工具包维护者 | 工具声明、安装与执行配对，权限判决交给策略端口 |
| [上下文记忆](modules/context-memory.md) `context-memory` | 上下文维护者 | 检索、嵌入、记忆、共享索引与释放 |
| [策略安全](modules/policy-safety.md) `policy-safety` | 安全策略维护者 | 审批、沙箱、出站访问和缺依赖拒绝 |
| [审计回执](modules/audit-receipts.md) `audit-receipts` | 审计维护者 | 回执签发、验证、锚定和必需观察失败传播 |
| [存储恢复](modules/persistence.md) `persistence` | 存储维护者 | 事件持久化、会话恢复与外溢存储 |
| [扩展自治](modules/extensions-autonomy.md) `extensions-autonomy` | 扩展维护者 | 插件注册、技能、子任务和工作进程 |
| [协议宿主](modules/protocols-host.md) `protocols-host` | 宿主维护者 | 协议适配、工作台、鉴权和宿主端口 |
| [评测运维](modules/evaluation-ops.md) `evaluation-ops` | 评测维护者 | 观测、评测、维护和计量端口 |
| [组合与启动](../src/kernel/composition) `composition` | 启动配置维护者 | 输入校验、配置快照、模块清单与装配顺序 |
| [跨模块契约](../src/contracts) `contracts` | 端口消费方维护者 | 只保留共享契约，由消费方复核变更 |
| [环境入口](../src/kernel/config/kernelEnv.ts) `environment` | 启动配置维护者 | 环境快照和子进程环境 |
| [共享配置](../src/kernel/config/schema) `config-schema` | 启动配置维护者 | 字段结构与限额规则 |
| [旧工具层](../src/kernel/util) `kernel-util` | 共用设施维护者 | 进程、文件等通用设施，逐项迁回所属能力 |
| [通用公开入口](../src/index.ts) `entry` | 架构负责人 | 审核已发布符号、包导出和兼容期 |

[逐条存量](../scripts/module-dependencies.baseline.txt)已清空。运行时核心只能依赖自身、基础层与契约，基础层只能依赖自身。静态导入、动态导入与类型引用都受检。

## 模块变更评审

提交人按[主责岗位](#模块责任与依赖基线)在[合并请求模板](../.github/pull_request_template.md)列出受影响的模块，填入实际复核人、意见和评审链接。未收到意见时保留“待确认”。模板用于记录人工评审，仓库中未配置按个人账号分派的 `CODEOWNERS`。

| 变更范围 | 由谁复核 | 复核依据 |
| --- | --- | --- |
| 模块内部实现 | 该模块主责岗位 | [模块手册](modules/README.md)中的不变量、失败路径及模块测试 |
| 跨模块端口或公开入口 | 提供方与受影响的消费方共同复核。共享契约由端口消费方牵头，通用包入口由架构负责人复核 | 对照调用点、类型和可观察行为，附[接口变更记录](#接口变更记录)及消费者契约 |
| 审批、权限、签发或必需观察者 | 相关模块另请安全策略或审计维护者复核 | 缺依赖时拒绝、失败传播和执行顺序。涉及回执时核对规范字节与锚定 |
| 提供方、工具或协议扩展 | 对应能力维护者与安装方 | 按[三项扩展演练](API_CONSUMERS.md#三项扩展演练)核对安装、隔离、拒绝、清理及实际改动范围 |

架构负责人每次发版前复核[依赖存量](../scripts/module-dependencies.baseline.txt)、[静态例外](STATIC_REVIEW.md)、[配置兼容项](CONFIG_OWNERSHIP.md)及[性能与行为趋势](PERFORMANCE_BASELINE.md)。在发布评审中列出本次清除项、继续保留的理由、责任人及下一次复核或删除条件。

## 接口变更记录

在合并请求中逐项写明稳定 SDK、扩展接口或内部契约的入口、符号、旧用法与新用法。签名未变时也要检查默认值、权限、错误码、取消、顺序和关闭语义。对外变化同步到 [CHANGELOG 的 Unreleased](../CHANGELOG.md#unreleased)，破坏性变化按[发布约定](RELEASE.md#1-版本策略)标明 **BREAKING**。稳定入口按[签名检查说明](API.md#22-顶层公开面)复核差异。子路径和运行行为另用消费方测试确认。

## 门禁评审

每次新增或修改检查，先给出一个现有检查会放过的真实回归和一个应通过的相邻改动。说明改名或迁移文件后是否仍能检出，优先补强现有检查。提交人记录执行命令、同环境新增耗时、日常维护动作、误报处理、维护者和退出条件。缺少前后对照时标明耗时未知，不能把整套测试的时长当作增量。

公开接口由 `npm run api:check` 按 `package.json#exports` 的显式入口核对。评审时检查参数是否可选、重载顺序及返回类型，单看导出数量会漏掉这些变化。

## 风险指标

| 范围 | 指标 | 核对内容 |
| --- | --- | --- |
| 公开面 | `pkg.subpaths` | `package.json#exports` 的键。符号签名另由 `npm run api:check` 校验 |
| 配置 | `config.envNames`、`config.envSites`、`config.bareReads`、`config.fields` | 环境变量名、读取位置、绕过分区的访问和字段范围 |
| 回合 | `core.turnWiringFields`、`core.turnLedgerWriters` | 回合装配字段和账本外的用量累加 |
| 错误 | `errors.bareThrows`、`errors.unknownSites` | 裸抛和未分类错误 |
| 测试 | `tests.sourceText`、`tests.v8Ignores`、`tests.v8IgnoreUnindexed` | 源码文本测试、覆盖率豁免及无效索引。每条指令按 [ADR-008](adr/ADR-008-coverage-evidence.md) 复核 |
| 验证 | `verify.gates`、`verify.checks` | 验证阶段和实际执行的检查 |
| 可达性 | `reach.indexUnreachableLines` | 从顶层入口不可达的代码，另见[接线说明](WIRING.md) |

## 阶段 6.3 架构验收

复核[模块边界](ARCHITECTURE.md)、[配置归属](CONFIG_OWNERSHIP.md)、[共享状态](STATIC_REVIEW.md#隐藏状态)和[公开接口](API_CONSUMERS.md)。检查模型、工具、协议扩展是否能通过现有端口安装，并用实际功能变更对照[性能基线](PERFORMANCE_BASELINE.md)。[后续工作](OPTIMIZATION_BACKLOG.md#后续工作)列出了尚需补齐的证据。

## 验收

在仓库根目录执行。先定位具体超限项并修复，再检查预算差异。不得通过增加豁免、提高上限或降低覆盖率门槛使验证通过。

```sh
npm run drift:check
npm run docs:modules:check
npm run verify
npm run bench:behavior
```

`bench:behavior` 单独核对固定场景和参考解。真实模型评测使用 `npm run eval:longtasks`，需要凭据且可能产生费用，未包含在 `verify` 中。
