# 收敛基线

运行 `npm run drift:check` 查看当前实测值、上限和超限项。风险指标由 `defaults/convergence-budget.json` 管理，只降不升。源码、脚本与文档体量仅供观察，不参与失败判定或预算写回。旧版迁移台账与额度说明见 [ADR-005](adr/ADR-005-gates-tests-and-budget-migration.md)。

## 模块责任与依赖基线

2026-12-23 按 `b6c05dfa` 的源码复核。[ADR-001](adr/ADR-001-module-map-and-core-isolation.md) 规定依赖方向，[扫描规则](../scripts/lib/moduleDependencyMatrix.ts)确定文件归属。下表前 11 行是能力和基础模块，后 4 行是扫描中单列的组合层、共享契约、旧工具层和通用入口。跨模块引用由引用方负责消减。

仓库没有指定个人的 `CODEOWNERS`。表中按维护职责分工，跨模块争议交架构负责人。可用 `git log -1 --format="%h %an" b6c05dfa -- src/kernel/core` 追溯改动。该目录、`src/foundation` 和 `src/index.ts` 当时的最近提交作者均为 `longlong`，对应 `b6c05dfa`、`bdebbf73`、`487643fa`。提交记录仅作联络线索。

| 模块 | 主责岗位 | 复核范围 | 跨模块引用<br>运行时 / 类型 | 配置<br>用户 / 派生 / 文件独有 | 静态例外<br>类 / 混合类成员 |
| --- | --- | --- | ---: | ---: | ---: |
| [基础层](modules/foundation.md) `foundation` | 基础原语维护者 | 纯计算与值类型，清除向契约层的反向类型引用 | 0 / 19 | — | — |
| [回合执行](modules/runtime-core.md) `runtime-core` | 运行时维护者 | 会话、回合、单步端口与取消，消减对旧工具层的引用 | 202 / 398 | 3 / 0 / 0 | 0 / 1 |
| [模型访问](modules/model-access.md) `model-access` | 模型接入维护者 | 模型注册、协议编解码、传输和计费 | 66 / 39 | 17 / 2 / 6 | — |
| [工具执行](modules/tools.md) `tools` | 工具包维护者 | 工具声明、安装与执行配对，权限判决交给策略端口 | 351 / 481 | 15 / 6 / 0 | 2 / 17 |
| [上下文记忆](modules/context-memory.md) `context-memory` | 上下文维护者 | 检索、嵌入、记忆、共享索引与释放 | 81 / 94 | 18 / 4 / 0 | 0 / 3 |
| [策略安全](modules/policy-safety.md) `policy-safety` | 安全策略维护者 | 审批、沙箱、出站访问和缺依赖拒绝 | 97 / 238 | 28 / 5 / 1 | 2 / 6 |
| [审计回执](modules/audit-receipts.md) `audit-receipts` | 审计维护者 | 回执签发、验证、锚定和必需观察失败传播 | 101 / 282 | 4 / 0 / 0 | 0 / 1 |
| [存储恢复](modules/persistence.md) `persistence` | 存储维护者 | 事件持久化、会话恢复与外溢存储 | 31 / 23 | 5 / 1 / 2 | — |
| [扩展自治](modules/extensions-autonomy.md) `extensions-autonomy` | 扩展维护者 | 插件注册、技能、子任务和工作进程 | 179 / 261 | 12 / 4 / 1 | 0 / 8 |
| [协议宿主](modules/protocols-host.md) `protocols-host` | 宿主维护者 | 协议适配、工作台、鉴权和宿主端口 | 118 / 288 | 5 / 0 / 2 | — |
| [评测运维](modules/evaluation-ops.md) `evaluation-ops` | 评测维护者 | 观测、评测、维护和计量端口 | 50 / 120 | 1 / 0 / 0 | 1 / 2 |
| [组合与启动](../src/kernel/composition) `composition` | 启动配置维护者 | 输入校验、配置快照、模块清单与装配顺序 | 418 / 331 | 2 / 0 / 3 | 0 / 4 |
| [跨模块契约](../src/contracts) `contracts` | 端口消费方维护者 | 只保留共享契约，由消费方复核变更 | — | — | — |
| [旧工具层](../src/kernel/util) `kernel-util` | 共用设施维护者 | 进程、文件等通用设施，逐项迁回所属能力 | 50 / 67 | — | 11 / 7 |
| [通用公开入口](../src/index.ts) `entry` | 架构负责人 | 审核已发布符号、包导出和兼容期 | 210 / 149 | — | — |
| **合计** | | | **1954 / 2790** | **110 / 22 / 15** | **16 / 49** |

横线代表这一组均为零。按[依赖矩阵](ARCHITECTURE.md#模块依赖矩阵)逐行汇总跨模块出边，类型与运行时分列。同一来源、目标和类型只算一次。[配置字段表](CONFIG_OWNERSHIP.md)按顶层字段主责计数，40 个与用户字段同名的文件键不重复计入。[静态清单](STATIC_REVIEW.md)只按登记范围计数，混合类按成员逐个计算。

**还存在模块循环。** 文件级运行时环、跨层违规和核心具体依赖均为 0。去掉组合层等支撑代码后，审计、上下文、评测、扩展、存储、安全、协议与工具这 8 个能力模块仍形成一个强连通分量。计入类型后成员相同。含支撑代码时为 12 个模块。

[逐条存量](../scripts/module-dependencies.baseline.txt)登记 939 条内部路径引用、111 条核心对 `kernel-util` 的引用、19 条基础层对契约的类型引用。另有 120 条按图登记的成环模块边，不能与文件引用直接相加。核心的 111 条旧工具层引用含 99 条运行时和 12 条类型引用。新增具体实现依赖仍由 `arch:check` 拒绝。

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
