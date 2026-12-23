# 收敛基线

运行 `npm run drift:check` 查看当前实测值、上限和超限项。风险指标由 `defaults/convergence-budget.json` 管理，只降不升。源码、脚本与文档体量仅供观察，不参与失败判定或预算写回。旧版迁移台账与额度说明见 [ADR-005](adr/ADR-005-gates-tests-and-budget-migration.md)。

## 模块责任与依赖基线

2026-12-23 在 `1272cadc` 基础上清除最后两类存量引用，按当前依赖图复核下表。[ADR-001](adr/ADR-001-module-map-and-core-isolation.md) 规定依赖方向，[扫描规则](../scripts/lib/moduleDependencyMatrix.ts)确定文件归属。下表前 11 行是能力和基础模块，后 6 行是组合、契约、环境、共享配置、旧工具和通用入口。跨模块引用由引用方负责消减。

仓库没有指定个人的 `CODEOWNERS`。表中按维护职责分工，跨模块争议交架构负责人。可用 `git log -1 --format="%h %an" b6c05dfa -- src/kernel/core` 追溯改动。该目录、`src/foundation` 和 `src/index.ts` 当时的最近提交作者均为 `longlong`，对应 `b6c05dfa`、`bdebbf73`、`487643fa`。提交记录仅作联络线索。

| 模块 | 主责岗位 | 复核范围 | 跨模块引用<br>运行时 / 类型 | 配置<br>用户 / 派生 / 文件独有 | 静态例外<br>类 / 混合类成员 |
| --- | --- | --- | ---: | ---: | ---: |
| [基础层](modules/foundation.md) `foundation` | 基础原语维护者 | 纯计算与值类型，只能依赖基础层 | — | — | — |
| [回合执行](modules/runtime-core.md) `runtime-core` | 运行时维护者 | 会话、回合、单步端口与取消 | 97 / 374 | 3 / 0 / 0 | — |
| [模型访问](modules/model-access.md) `model-access` | 模型接入维护者 | 模型注册、协议编解码、传输和计费 | 66 / 39 | 17 / 2 / 6 | — |
| [工具执行](modules/tools.md) `tools` | 工具包维护者 | 工具声明、安装与执行配对，权限判决交给策略端口 | 318 / 445 | 15 / 6 / 0 | 2 / 17 |
| [上下文记忆](modules/context-memory.md) `context-memory` | 上下文维护者 | 检索、嵌入、记忆、共享索引与释放 | 94 / 117 | 18 / 4 / 0 | 0 / 3 |
| [策略安全](modules/policy-safety.md) `policy-safety` | 安全策略维护者 | 审批、沙箱、出站访问和缺依赖拒绝 | 111 / 219 | 28 / 5 / 1 | 2 / 6 |
| [审计回执](modules/audit-receipts.md) `audit-receipts` | 审计维护者 | 回执签发、验证、锚定和必需观察失败传播 | 102 / 257 | 4 / 0 / 0 | 0 / 1 |
| [存储恢复](modules/persistence.md) `persistence` | 存储维护者 | 事件持久化、会话恢复与外溢存储 | 49 / 49 | 5 / 1 / 2 | 0 / 1 |
| [扩展自治](modules/extensions-autonomy.md) `extensions-autonomy` | 扩展维护者 | 插件注册、技能、子任务和工作进程 | 182 / 294 | 12 / 4 / 1 | 0 / 8 |
| [协议宿主](modules/protocols-host.md) `protocols-host` | 宿主维护者 | 协议适配、工作台、鉴权和宿主端口 | 121 / 294 | 5 / 0 / 2 | — |
| [评测运维](modules/evaluation-ops.md) `evaluation-ops` | 评测维护者 | 观测、评测、维护和计量端口 | 48 / 116 | 1 / 0 / 0 | 1 / 2 |
| [组合与启动](../src/kernel/composition) `composition` | 启动配置维护者 | 输入校验、配置快照、模块清单与装配顺序 | 460 / 376 | 2 / 0 / 3 | 0 / 4 |
| [跨模块契约](../src/contracts) `contracts` | 端口消费方维护者 | 只保留共享契约，由消费方复核变更 | — | — | — |
| [环境入口](../src/kernel/config/kernelEnv.ts) `environment` | 启动配置维护者 | 环境快照和子进程环境 | 2 / 1 | — | — |
| [共享配置](../src/kernel/config/schema) `config-schema` | 启动配置维护者 | 字段结构与限额规则 | 2 / 4 | — | — |
| [旧工具层](../src/kernel/util) `kernel-util` | 共用设施维护者 | 进程、文件等通用设施，逐项迁回所属能力 | 66 / 58 | — | 11 / 7 |
| [通用公开入口](../src/index.ts) `entry` | 架构负责人 | 审核已发布符号、包导出和兼容期 | 211 / 149 | — | — |
| **合计** | | | **1929 / 2792** | **110 / 22 / 15** | **16 / 49** |

横线代表这一组均为零。按[依赖矩阵](ARCHITECTURE.md#模块依赖矩阵)逐行汇总跨模块出边，类型与运行时分列。同一来源、目标和类型只算一次。[配置字段表](CONFIG_OWNERSHIP.md)按顶层字段主责计数，40 个与用户字段同名的文件键不重复计入。[静态清单](STATIC_REVIEW.md)只按登记范围计数，混合类按成员逐个计算。

**文件和模块的循环依赖均已清零。** [拆环复核](#63-拆环复核)记录各项依赖方向和迁移依据。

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

**记录示例**。提交 `487643fa` 在 [`/embed`](../src/embed.ts) 增加 `A2aProtocol`、`A2aCardVerifier` 和类型 `A2aAgentCard`。宿主维护者核对[导入迁移](API.md#导入迁移对照表)，消费方核对[协议与名片验证](../tests/contract/a2aProtocolContract.test.ts)。原 [`/protocols`](../src/protocolsPublic.ts) 导入从替代入口发布时起保留一个完整的 minor 版本。到期后先复核[使用方](API_CONSUMERS.md#宿主接入)再决定删除，直接构造服务端的宿主仍用原入口。过渡期用[入口兼容测试](../tests/coverage/wave4/receipts-evolution/zero/rootEntries.zero.test.ts)确认两个入口共用同一实现。这里记录可复现的差异，不推定历史审批人。

## 门禁评审

每次新增或修改检查，先给出一个现有检查会放过的真实回归和一个应通过的相邻改动。说明改名或迁移文件后是否仍能检出，优先补强现有检查。提交人记录执行命令、同环境新增耗时、日常维护动作、误报处理、维护者和退出条件。缺少前后对照时标明耗时未知，不能把整套测试的时长当作增量。

例如 `npm run api:check` 防止符号总数不变时改变参数可选性或重载顺序。它从顶层入口跟踪公开声明，内部文件移动后仍能比较签名。[正反例](../tests/unit/publicSignatures.test.ts)覆盖私有实现变化与公开签名变化，[快照检查](../tests/unit/apiSurfaceGate.test.ts)还覆盖缺失清单和通配转发。维护成本包括运行 TypeScript 声明分析、人工解释签名差异及复核[快照](../scripts/api-golden.json)。编译器升级产生差异时由架构负责人核对消费者后再决定是否更新。仅在替代检查能覆盖这些反例时退役原检查。

2026-12-23 在原工程使用 Node 24.22.1、npm 11.19.1 和 TypeScript 7.0.2，单独运行 `npm run api:check` 用时 17.45 秒，核对 60 个符号和 613 条声明，退出 0。这是一次完整检查的耗时。没有旧版同环境对照，签名规则的增量耗时未知。

## 历史复核

原审计使用 `93ebd836` 和当时的未提交改动，无法仅凭该提交精确恢复。后继提交 `c11f16a1` 相比它改动了 18 个源码文件。`c11f16a1`、`65e1542f` 和 `7a1600de` 的 `src` 树相同，均为 `88da3059`，选择标准更新后的 `7a1600de` 复核当时的干净版本。

在 Windows 上使用 Node 24.22.1、npm 11.19.1。各历史版本分别用 `git archive` 在仓库外解包，核对 `package-lock.json` 的 Git 对象均为 `195f8eac` 后，共用当前安装的依赖。在每份副本根目录运行该版本自己的脚本。以下退出码仅对应列明的检查，未重跑各历史版本的完整验证。`7a1600de` 与 `b6c05dfa` 的同机对照另见[性能与行为基线](PERFORMANCE_BASELINE.md)。

| 提交 | 按顺序运行的 npm 脚本 | 复核结果 | 整链退出码 |
| --- | --- | --- | ---: |
| `7a1600de` | `arch:check`、`drift:check` | 架构扫描 2955 文件，源码体量统计 2954 个文件、201556 行、968 个导出类，符合[原方案第 9.2 节](../ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md)的复核数字 | 0 |
| `cf0f71ce` | `arch:check`、`config:consumer:check`、`impure:static:check`、`drift:check` | [待办](OPTIMIZATION_BACKLOG.md)初始盘点，架构扫描 3073 文件，19 个切片字段有消费点，52 个 I/O 类、10 个可变字段，20 项指标通过 | 0 |
| `df3a7f7e` | `impure:static:check`、`config:consumer:check`、`arch:check` | 静态初查 52 个 I/O 类、10 个可变字段，19 个切片字段有消费点，架构扫描 3075 文件 | 0 |
| `82df68b6` | `arch:check`、`config:consumer:check`、`impure:static:check` | 架构扫描 3103 文件，37 个切片字段有消费点，16 个 I/O 类、49 个混合类成员、0 个可变字段 | 0 |

`b6c05dfa` 的架构扫描含 3135 个文件，体量统计为 3134 个，前者还包含 [Worker 入口](../src/kernel/plugin/worker/pluginWorkerMain.mjs)。跨版本只比较同口径的指标。新扫描器读取 `moduleOf` 声明，直接扫描 `82df68b6` 的旧清单会报“未读到任何模块依赖声明”。因此只给出当前模块矩阵，不把缺失的历史指标记成零。

## 验证记录

### 阶段 6.2 原工程验收

2026-12-23 在 Windows 原工程的工作树（基于 `b6c05dfa`，含未提交改动）执行 `npm run verify`，使用 Node 24.22.1、npm 11.19.1、TypeScript 7.0.2 和 Vitest 5.1.2。最终一次使用默认并行设置，15:38:08 至 15:59:29，整链退出 **0**。这是一次成功运行的耗时，未合并[隔离副本的性能样本](PERFORMANCE_BASELINE.md)。

| 原工程检查 | 结果 |
| --- | --- |
| 类型、静态、构建 | 通过。未修改产品源码、验证脚本、覆盖率范围、阈值或豁免 |
| 一致性、变异 | 75 项一致性检查通过，确认 39 个预期失败。16 个变异全部被检出，移除守卫测试的反向检查通过 |
| 常规测试 | 1110 个文件，8002 项通过、3 项按条件跳过，耗时 995.80 秒 |
| 全源覆盖率 | 语句 99.41%，行 99.64%，函数 99.08%（8973/9056），分支 98.04%（33032/33691） |
| 压力、公开面 | 9 个文件的 24 项压力测试全部通过，耗时 33.59 秒。SDK 快照 60 个符号、613 条声明一致，配置、视图和静态检查通过 |

**本轮补测**。7 个文件的 46 项定向测试通过。新增[SDK 配置契约](../tests/contract/sdkConfigValidation.test.ts)，复核[安全档位](../tests/unit/config/configSnapshotComposer.test.ts)、[宿主快照隔离](../tests/unit/hostFacadePorts.test.ts)、[语言服务并发首用与关闭](../tests/coverage/adapters/lspAdapters.test.ts)、[媒体取消](../tests/unit/mediaDomain.test.ts)、[锚定与验签拒绝](../tests/unit/rekorV2AnchorAdapter.test.ts)和[信任根时间边界](../tests/unit/tufTrustRootResolver.test.ts)。[模块手册](modules/README.md)已同步顶层契约测试引用数。

**既有契约**。全量运行还覆盖[沙箱拒绝](../tests/unit/sandboxFailClosed.test.ts)、[多实例并发写入](../tests/stress/instances.stress.ts)、[压缩字节一致](../tests/contract/compactionDeterminism.test.ts)与[重建](../tests/unit/compactionReconstructor.test.ts)、[回执链](../tests/contract/receiptChain.test.ts)、[MCP](../tests/contract/mcpProtocolMatrix.test.ts)、[A2A](../tests/contract/a2aProtocolContract.test.ts)、[AG-UI](../tests/unit/agUiConformanceVerifier.test.ts)、[ACP](../tests/integration/acpStdioKernel.test.ts)及[工作台](../tests/contract/workbenchBridge.test.ts)。本机跳过 Windows 不适用的文件权限用例、仅 Linux 的只读任务目录用例，以及原生模块可用时不适用的降级用例。

**中间结果**。补测前按全源生成明细，7994 项通过，函数和分支未达标，退出 1。仅跑上述 7 个文件生成明细时未达到全仓门槛，退出 1。前两次完整验证在不同文件连续超时后手动停止（均为 −1），相关 8 个文件分两批复测，47 项和 41 项均通过。随后临时设置 `VITEST_MAX_WORKERS=1`，两个包外子进程失败，模块索引也已过期，整链退出 1。更新索引后这两个测试文件的 9 项全部通过，最后按默认设置重跑整链。

### 阶段 0.1 历史验证

原工程使用与历史复核相同的 Node 与 npm，安装记录和锁文件均为 TypeScript 7.0.2、Vitest 5.1.2。

- **已推送的 `b6c05dfa`**。提交前验证的暂存树与提交树相同（`1e143b3d`）。`npm run verify` 通过类型、静态、构建、一致性与变异检查，在覆盖率阶段退出 1。7992 项通过、2 项失败、3 项跳过，用时 587.79 秒（仅覆盖率阶段）。压力和公开面检查未执行。
- **干净提交复现**。`npm test -- tests/unit/contractTestImports.test.ts tests/coverage/wave6/adapters/configEvents.coverage.test.ts` 退出 1，同两项失败。两份工具包测试越过契约测试的公开导入边界。回执刷新测试匹配外层错误文本，实际原始错误已保存在 `cause`。
- **复测范围**。保留两份测试的文件内容，将内部工具包安装判据归到[单元测试](../tests/unit/toolPackages.test.ts)，经真实宿主的工具执行归到[集成测试](../tests/integration/toolPackageExtension.test.ts)。[回执测试](../tests/coverage/wave6/adapters/configEvents.coverage.test.ts)同时验证错误类型、错误码、发生阶段、原始原因和下游未执行。未修改产品实现、导入门禁或覆盖率阈值。
- **修正测试后**。同一原工程再次执行 `npm run verify`，1109 个测试文件全部通过，7994 项通过、3 项跳过，覆盖率阶段用时 609.43 秒。语句 99.26%、行 99.53%，函数 98.74% 低于 99%，分支 97.89% 低于 98%。整链退出 1。
- **补查**。更正静态清单的责任字段后，单独运行下列检查，整链退出 0。24 项压力测试通过，配置表、静态清单、架构、模块文档和预算检查通过。完整验证的结论仍按上一行记录。

```sh
npm run stress && npm run verify:surface && npm run arch:check && npm run docs:modules:check && npm run drift:check && git -c core.safecrlf=false diff --check
```

两次完整验证从日志创建到最后写入分别约 773 秒和 800 秒，均在覆盖率阶段结束。第二次运行期间另有历史归档检查。这两个时长仅供排查，性能对照另见[性能与行为基线](PERFORMANCE_BASELINE.md)。

## 阶段 6.3 架构验收

**暂不转入常规维护。** 按[优化方案](../ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md)第 14.3 节复核 `690674de`，拆环及内部路径迁移后已复验模块边界。[最后两类存量引用](#运行时核心与基础层解耦)已清零，插件指标仍靠静态清空隔离测试。三项扩展演练通过，尚缺连续 2 至 3 个真实功能 PR 的对照记录。

| 条件 | 本轮判定与证据 |
| --- | --- |
| 模块边界 | **无环，跨模块内部路径已清零**。3,267 个文件的运行时图和合并类型后的图均无环。核心对受限实现的直接依赖为 0。[模块矩阵](ARCHITECTURE.md#模块依赖矩阵)保留入口及其转发边。 |
| 配置单源 | **已迁范围通过**。[字段表](CONFIG_OWNERSHIP.md#字段复核基线)核对了 110 个可写字段与 22 个派生字段，37 个已迁字段均有消费者。核心未发现直接读取环境的调用。安全档位、缺省与非法值见 [6.2](#阶段-62-原工程验收)。[宿主 HTTP 部分限额和 preview](CONFIG_OWNERSHIP.md#保留范围与移除条件)只确认了解析，未验证宿主执行限额。 |
| 静态状态 | **未通过**。清单覆盖 16 个 I/O 候选类、49 个静态成员。可重新赋值的静态字段为 0，仍有[插件指标表](STATIC_REVIEW.md#隐藏状态)在进程内共享，两个测试文件在用例前调用静态 `reset()`。 |
| 模型、工具、协议 | **演练通过**。[三项扩展](API_CONSUMERS.md#三项扩展演练)共 4 个实现与测试文件，5 项测试通过。核心、中央配置与注册表均未改动。模型和问答协议从包外调用，目录工具包在仓内经真实宿主执行。 |
| 公开接口与质量门禁 | **现有契约通过，旧入口待迁**。SDK 快照 60 个符号、613 条声明一致。安全、一致性、变异与压力测试沿用 6.2 的原工程结果。[旧入口](API.md#导入迁移对照表)按 5.5 在替代入口发布、公告弃用并保留一个完整的 minor 版本后复核消费者。 |
| 真实变更成本与性能 | **证据不足**。[同机对照](PERFORMANCE_BASELINE.md)中预热后回合 p95 从 7.355 降至 6.675 毫秒，冷导入 p95 从 2435 升至 3426 毫秒，另一组首次导入样本方向相反。首回合前堆占用增加约 0.33 MiB。尚不能据此认定启动性能稳定。后续真实 PR 按[评审模板](../.github/pull_request_template.md)逐次记录改动文件、核心与装配改动、测试成本和同机性能。 |

### 运行时核心与基础层解耦

相对 `1272cadc`，核心到 `kernel-util` 的 107 条引用（95 条运行时、12 条类型）与基础层到 `contracts` 的 19 条类型引用均降至 0。原有跨模块内部路径与模块环保持为 0。

- [Agent 装配入口](../src/kernel/composition/agent.ts)按实例传入日志、编号、检查点、记忆注入和长任务服务。上下文模块负责压缩与投影，安全模块在结果落账前处理打码、隔离与外溢，存储模块维护检查点与副作用日志。
- 基础层保留纯算法与最小输入类型。沙箱拒绝归安全模块，技能筛选归上下文模块，工具结果预算归回合。JSON-RPC 的消息构造与守卫随协议契约维护。
- 保留包导出和 `/runtime` 的原构造入口。内部直接引用按所属模块迁移。核心提示与插话词表通过包内 JSON 资源载入，缺失资源会阻止模块加载。
- `npm run arch:check` 与 `npm run arch:update` 都拒绝这两类依赖。[负例](../tests/unit/moduleDependencyMatrix.test.ts)预填旧存量后再次检查，防止通过更新快照放行。

### 跨模块内部路径迁移

相对 `87fb40a7`，379 个文件的 871 条内部路径引用（842 条运行时、29 条类型）降至 0。8 个共用的纯计算类迁入基础层，其中数组访问的 4 条核心引用不再经过旧工具层。该阶段保留的 19 条基础层类型引用已在后续解耦中移除。存量表只删除已迁移的文件边。

包导出路径保持原样。仓内调用方经[模块入口清单](../scripts/lib/moduleInterfaces.ts)列明的具名入口、基础层或契约访问其他模块。预算状态工具只需要快照，适配器环境入口不提供切换快照的操作。运行时如何传递环境值仍由配置迁移任务负责。

拆分可选入口时分别核对 17 个 JavaScript 包入口的静态依赖。主入口静态可达文件从 886 个增至 974 个，新增的具名转发文件会参与加载，17 个入口均未提前加载原先不依赖的实现。默认路径外的独立入口及兼容文件见[逐文件登记](../defaults/offpath-policy.json)。

在 Windows 原工程使用 Node 24.22.1、npm 11.19.1、TypeScript 7.0.2 执行 `npm run verify`，整链退出 **0**。常规测试 8,010 项通过、3 项跳过，压力测试 24 项通过。协议一致性、16 个变异和公开接口检查均通过。336 条覆盖率豁免的目标、理由和证据不变。

**冷导入对照。** 旧版隔离副本的 `npm run build` 因 TypeScript 7 写入副本目录被拒绝（TS5033）退出 2。沿用[性能基线](PERFORMANCE_BASELINE.md#样本与判读)的对照方法，两份副本均使用已安装的 `node node_modules/typescript-legacy/bin/tsc -p tsconfig.json`，版本 5.9.3，均退出 0。复制运行资产后，交替先后顺序，每版用 8 个独立 Node 进程计时导入 `dist/index.js`。中位数从 2,669 毫秒升至 2,719 毫秒，配对变化中位数 +4.4%，旧版样本观察容差 ±6.4%。样本有限，不能据此排除冷启动回退。

### 6.3 拆环复核

| 原来的回路 | 现在的依赖方向 |
| --- | --- |
| 工具与扩展自治、子代理与装配 | [工作流工具](../src/kernel/autonomy/tools/workflow)归扩展自治。[主装配](../src/kernel/composition/tools/agentTools.ts)和 [`/runtime` 工作流入口](../src/kernel/composition/workflowRunner.ts)注入子代工厂。扩展只使用[子代执行端口](../src/contracts/ports/subagent/subagentExecutionPorts.ts)，不再导入启动清单。 |
| 审计、策略、存储、评测 | 缓存、存储与策略直接使用基础层 JCS，事件证明和污点承诺共用 [Merkle 树](../src/foundation/merkleTree.ts)。[治理入口](../src/kernel/governance/wasmPolicyEvaluator.ts)绑定签名验证，策略适配器保留检查顺序。晋升账本、遥测链、审计字段守卫归审计模块。 |
| 工作台与完整宿主 | [工作台宿主](../src/kernel/composition/workbenchHostFactory.ts)提供所需的鉴权、日志、环境和端口服务。完整宿主复用这些服务，工作台无需创建完整宿主。 |
| 运行时、配置与共享工具 | 共享令牌与错误类型进入契约层。环境入口和共享 schema [分别计入矩阵](adr/ADR-001-module-map-and-core-isolation.md#阶段-63-的依赖方向)，两者只可依赖自身、契约和纯算法。 |
| 文件内的反向类型引用 | 类型直接引用定义处，常量与其派生类型放在一起。协调器池和污点累加器按需要的行为约束类型。哨兵只读取诊断字段。 |

第一次复核时，8 个能力模块互相可达，包含支撑代码时为 12 个。先拆除上下文与评测的回路，再拆除剩下的 7 个能力模块之间的回路。文件级补查另发现 32 组包含类型引用的循环。现在[架构快照](ARCHITECTURE.md#依赖图快照机检)中的文件图、完整模块图和能力模块子图，单看运行时或加入类型后均无环。

相对于 `690674de`，成环模块边从 120 条减到 0，内部路径引用从 939 条减到 871。24 条保留的旧引用随调用方或定义文件迁移，逐条对应原记录，未把旧路径留作第二份许可。两个包外装配入口已在[可选路径登记](../defaults/offpath-policy.json)列明用途。原有 336 处覆盖率豁免只同步位置，未增加豁免或提高风险上限。

**拆环后的整体验收。** 2026-12-23 在 Windows 原工程使用 Node 24.22.1、npm 11.19.1 运行 `npm run verify`。首次在配置文档检查退出 1，原因是限额定义迁移后生成器漏读了 7 个字段。[文档生成与消费检查](../scripts/lib/configSliceSources.ts)现共用目录清单，[配置表](API.md)保留原有 30 个切片字段。[回归测试](../tests/contract/configDocTable.test.ts)覆盖只有共享定义目录及两个目录同时存在的情况。

重新执行完整 `npm run verify` 退出 **0**。常规测试 8,007 项通过、3 项跳过，压力测试 24 项全部通过。复核 3,140 个源码文件和 9,936 条依赖，未解析引用、自引用、文件环及模块环均为 0。

**上下文与评测的首轮复核。** [命中率统计](../src/kernel/context/repoMap/cacheHitRateCollector.ts)由唯一的生产使用方[仓库地图引擎](../src/kernel/context/repoMap/repoMapContextEngine.ts)持有。上下文到评测的运行时和类型引用各从 1 降到 0。反向保留 3 条运行时引用，包括[长记忆评测](../src/kernel/eval/longMemEval.ts)的检索供给和[评测入口](../src/eval.ts)的检索融合、消融评测导出。此步将涉及循环的能力模块从 8 个减到 7 个。

在 Windows 原工程使用 Node 24.22.1、npm 11.19.1。改动前先经 `cacheStats()` 验证空快照、命中率、不同引擎隔离与清理缓存后的累计读数。改动后以下整链退出 **0**，7 个文件的 60 项测试通过。

```sh
npm run arch:update && npm run arch:check && npm run boundary:check && npm run style:check && npm run verify:types && npm run typecheck:scripts && npm run api:check && npm test -- tests/coverage/wave4/media-context/repoMapContextEngine.coverage.test.ts tests/coverage/config/observabilityExporters.test.ts tests/unit/repoMapEnginePool.test.ts tests/unit/compositionDisposeRepoMap.test.ts tests/unit/longMemEvalInjection.test.ts tests/unit/moduleDependencyMatrix.test.ts tests/unit/capabilityPorts.test.ts
```

**扩展演练复验**。在 `690674de` 上使用 Node 24.22.1、npm 11.19.1，以下整链退出 **0**。定向测试另有 5 项未匹配名称。完整 `npm run verify` 的执行时点和结果见 [6.2](#阶段-62-原工程验收)。

```sh
npm run arch:check && npm run docs:modules:check && npm run verify:surface && npm test -- tests/integration/toolPackageExtension.test.ts tests/contract/sdkPackage.test.ts -t "扩展工具包|注册重名模型|包外问答协议"
```

## 结构约束

- 工具调用经 `StepToolExecutor`，非工具副作用经 `EffectExecutor`。审批、沙箱、取消和审计不能被绕开。
- `SessionStateStore` 保存跨回合状态，`TurnPolicy` 管理单个回合的步数、预算与限制。生命周期见[架构](ARCHITECTURE.md)。
- 配置按字段确定唯一校验方，已迁入切片的字段由切片负责。配置表由源码生成，`npm run config:consumer:check` 校验消费者。
- 行为变更需要契约和失败场景验证。按[模块手册](modules/README.md)查找对应测试。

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

## 验收

在仓库根目录执行。先定位具体超限项并修复，再检查预算差异。不得通过增加豁免、提高上限或降低覆盖率门槛使验证通过。

```sh
npm run drift:check
npm run docs:modules:check
npm run verify
npm run bench:behavior
```

`bench:behavior` 单独核对固定场景和参考解。真实模型评测使用 `npm run eval:longtasks`，需要凭据且可能产生费用，未包含在 `verify` 中。
