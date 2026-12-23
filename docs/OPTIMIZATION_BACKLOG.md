# 架构优化待办与验收

首次盘点使用 `cf0f71ce`，当前[模块基线](CONVERGENCE.md#模块责任与依赖基线)已纳入 `690674de` 之后的循环依赖修复，按[优化方案](../ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md)第 9 至 11 节、14.2 和 14.3 节合并重复事项。里程碑已进入阶段 5，前几个阶段还有需要补齐的内容。勾选表示已完成该行的验收，未勾选表示尚有工作或缺少验收证据。标注“待核验”的项目先查已有实现和测试，避免重复开发。

## 已确认的基础

- [x] 阶段 0 已有 [ADR-001 至 ADR-007](adr/README.md)，覆盖模块、配置、静态方法、公开接口、门禁和同步边界。
- [x] 阶段 1 已有配置组合器、成本预算和模型访问切片。语料缓存的环境配置另由启动层解析。
- [x] 阶段 2 已迁移语料遍历、索引、缓存 TTL 和工作区技能发现。已修复清理后旧任务重新填入索引。
- [x] 阶段 4 的核心具体依赖检查已归零。按文件检查的运行时循环和跨层违规也已归零。
- [x] 阶段 5 已把体量指标改为观察项，冻结运行时宽入口并移除 10 个无生产调用方的内部转发文件。

## 阶段 5 公开接口、门禁和测试 · 等待弃用期

- [x] 5.1 [顶层 SDK](../src/index.ts) 已改为显式具名导出，区分类型和值。`api:check` 核对原有 60 个符号一致。
- [x] 5.2 `api:check` 已按[存量清单](../scripts/api-wildcards.json)检查通配转发。覆盖等量替换、类型转发、命名空间别名、重复和退役后重新加入。见[快照校验](../tests/unit/apiSurfaceGate.test.ts)和[入口变异测试](../tests/unit/gateMutation.test.ts)。
- [x] 5.3 [签名快照](../scripts/api-golden.json) 已按稳定入口记录导出名、类型与值和可达声明。`api:check` 检查参数、返回值、泛型、重载、可选性和公开类型变化，报告新旧行。见[回归用例](../tests/unit/publicSignatures.test.ts)和[迁移说明](API.md)。
- [x] 5.4 [仓内使用情况与迁移顺序](API_CONSUMERS.md)已覆盖 README、宿主示例、集成和契约测试，区分稳定 SDK、候选扩展 SPI 和内部代码。模型注册沿用 `/adapters` 具名接口，仓内测试替身不发布。
- [ ] 5.5 按消费者迁移宽入口。每批核对打包导出闭包，替代入口发布并公告弃用后保留一个完整的 minor 版本，再逐批移除旧别名和转发。
  - 首批已将四个入口的 18 处通配转发改为具名导出，示例和测试优先使用顶层或 `/mcp`。
  - 第二批已迁移[三个宿主示例](../examples/host-integration/README.md)。租约和工作流走 `/embed`，检查点迁移走 `/maintenance`。JSONL、SQLite 和自定义存储共用实例租约，保留旧静态方法以兼容存量宿主。
  - 第三批已核对恢复、中断和会话完整性测试。[中断恢复契约](../tests/contract/interruptResume.test.ts)只经顶层 SDK 验证重启后的批准、拒绝、改参和无效裁决。保留原有 20 个[内部用例](../tests/unit/interruptResume.test.ts)。会话完整性测试仅为旧租约兼容保留 `/runtime`。
  - 第四批已将[身份委托契约](../tests/contract/delegationWiring.test.ts)迁到 `/receipts`。保留 `/adapters` 的旧身份导入，签发、验签和工具授权逻辑不变。
  - 第五批已迁移 `PendingRequest` 和 `McpInputRequest` 的测试引用，分别复用顶层 SDK 和 `/mcp` 的现有类型。原类型导出保留，`/contracts` 在契约测试中仍有 `MemoryExtractorPort` 一处引用。
  - 第六批已将 [A2A 协议和名片验证](../tests/contract/a2aProtocolContract.test.ts)迁至 `/embed`，服务句柄由 `AttestKernel.serveA2a` 推导。旧入口两处通配转发已改为具名导出，保留兼容性覆盖。
  - 第七批已将[记忆提取器测试](../tests/contract/memoryDirectoryTool.test.ts)改为复用 `/tools` 的构造参数类型。`/contracts` 的 43 处通配转发已清零，保留全部 236 个导出。示例、集成和契约测试均已迁离该入口。
  - 第八批已将 [`/runtime`](../src/runtimePublic.ts) 的 116 处通配转发改为具名导出，保留全部 398 个名称。旧宿主租约互斥、恢复守卫和可观测性字段归并继续通过原入口验证。
  - 第九批已将 [`/adapters`](../src/adaptersPublic.ts) 的 44 处通配转发改为具名导出，保留全部 113 个名称。[模型注册测试](../tests/unit/modelAdapterRegistryInjection.test.ts)已覆盖从公开入口查询规格并创建模型。
  - 第十批已将 [`/protocols`](../src/protocolsPublic.ts) 的 14 处通配转发改为具名导出，保留全部 140 个名称。[兼容测试](../tests/coverage/wave4/receipts-evolution/zero/rootEntries.zero.test.ts)覆盖与 `/mcp` 和 `/embed` 共用的 8 个导出。
  - 第十一批已将 [`/agui`](../src/agui.ts) 改为具名导出，保留全部 41 个名称。事件映射、事件流、协议一致性和 HTTP 服务测试均通过该入口调用。
  - 第十二批已将 [`pluginRegistry.ts`](../src/kernel/plugin/pluginRegistry.ts) 和 [`registrySources.ts`](../src/kernel/plugin/registrySources.ts) 改为具名导出，保留 `/runtime` 的插件注册接口。`src` 通配转发已清零，[存量清单](../scripts/api-wildcards.json)保留空数组，继续检查新增转发。
  - 5.5 仍待替代入口正式发布并公告弃用满一个 minor 版本后复核旧别名和转发。
- [x] 5.6 [包外契约测试](../tests/contract/sdkPackage.test.ts)已覆盖当前稳定 SDK 的配置和安全拒绝，以及扩展失败与回执复核。四组用例共用包加载和进程清理逻辑。保留迁移所需的行为测试，随模块迁移逐步合并只检查路径或实现细节的重复用例。
  - 首批已补[顶层 SDK 配置契约](../tests/contract/sdkPackage.test.ts)。[包外宿主](../tests/fixtures/sdk-consumer/config.mjs)检查默认值、显式零值优先级、记忆范围规范化、预算和模型重试非法值拒绝。未知键问题见 1.6。
  - 第二批已补[模型扩展注册失败](../tests/fixtures/sdk-consumer/modelRegistry.mjs)。扩展与内置模型重名、两个扩展重名均抛出 `CONFIG_ERROR`。失败前后创建的默认表都保留原模型，移除冲突后可以重新注册。
  - 第三批已补[回执签发与复核](../tests/fixtures/sdk-consumer/receipts.mjs)。包外宿主通过 `/receipts` 验证 JSON 传递后的回执和签名摘要，覆盖缺少信任根、中间回执被改、尾条丢失。3.3 已将生成的签名密钥转换为 Node `KeyObject`，在 Node 24.22.1 下复核公钥导出。
  - 第四批已补[安全拒绝](../tests/fixtures/sdk-consumer/safety.mjs)。全放行审批与直通沙箱组合在未明确确认风险时返回 `CONFIG_ERROR`。缺省审批、询问无人应答、审批放行但沙箱拒绝时，工具均未执行。审批和沙箱都放行时只执行一次。每次调用都按调用标识配对一条结果，回合正常结束。
- [x] 5.7 已补[端口失败与运行实例隔离契约](../tests/contract/runtimePortFailures.test.ts)、[审批](../tests/property/approvalPriority.property.test.ts)与[存储](../tests/property/storageAppend.property.test.ts)属性测试及关键域变异守卫。[豁免索引](../defaults/v8-ignore-index.json)逐项绑定代码、责任目录、依据与移除条件。无豁免对照和分层调整前的等效判据见 [ADR-008](adr/ADR-008-coverage-evidence.md)。覆盖率范围和门槛保持不变。
- [x] 5.8 已对齐[架构](ARCHITECTURE.md)、[API](API.md)、[运维](OPERATIONS.md)、[发布](RELEASE.md)和[收敛基线](CONVERGENCE.md)。[模块手册](modules/README.md)列出责任、不变量、入口、配置与测试。`npm run docs:modules` 生成索引和引用统计，`npm run docs:modules:check` 校验一致性。历史记录归入 [ADR](adr/README.md) 与[变更记录](../CHANGELOG.md)。

## 当前主线 · 阶段 2 清理不必要的静态服务

- [x] 2.1 已复核[静态例外清单](../defaults/impure-static-allowlist.json)中的 52 个 I/O 候选类和 10 个可变字段，逐项记录责任方、保留原因和移除条件。[复核记录](STATIC_REVIEW.md)列出混合类、间接读写、时间、随机和隐藏缓存。后续按 2.2 至 2.7 迁移和验证。
- [x] 2.2 已拆分[插件包读取](../src/kernel/plugin/bundleReader.ts)与[纯解码](../src/kernel/plugin/bundleDecoder.ts)，私有源共用读取器。插件装载、目录探测和注册源传输已改用实例，撤销 4 项静态例外。[运行时契约](../tests/contract/pluginRuntime.test.ts)覆盖原有同步返回值、缺文件、损坏包、无清单及非法 JSON 拒绝。
- [x] 2.3 已复核 44 个候选类。配置与信任、启动与探测、评测、网络传输、工具风险规则和工作树等迁出 28 项，保留 16 个平台适配器并[逐组说明理由](STATIC_REVIEW.md#保留的-16-个平台适配器)。[实例隔离测试](../tests/unit/runtimeServiceIsolation.test.ts)覆盖环境、授权记录、地址判定和锁释放。
- [x] 2.4 已核对并移除[全部 10 个可变静态字段例外](STATIC_REVIEW.md#24-共享状态)。两个沙箱共用可注销的退出监听，控制台策略按执行环境隔离，告警由日志实例去重。CRC 表和词典使用只读数据，工具文案复用目录校验结果。
- [x] 2.5 [审计与回执](STATIC_REVIEW.md#25-审计与回执)已分离时钟、工件读写和验证器。核对固定输入下的签名字节、篡改、过期、缺字段、锚定失败、写入失败及历史链拒绝，撤销 3 个静态类例外。
- [x] 2.6 已验证[实例隔离与释放](STATIC_REVIEW.md#26-实例隔离与释放)。覆盖指令缓存、请求指纹、索引池、重试和会话回卷。调度器、工作区协调器和引用图的测试使用独立实例，去掉进程级清空和原型覆写。
- [x] 2.7 已记录[静态成员的保留理由](STATIC_REVIEW.md#27-静态成员的保留理由)，[门禁](../tests/contract/impureStaticCheck.test.ts)对混合类按导入符号和成员名核对。现存 34 个混合类的 49 个成员逐项登记，新增成员需单独复核。

## 阶段 1 遗留 · 配置单一来源

- [x] 1.1 已补齐[配置归属表](CONFIG_OWNERSHIP.md)，覆盖 110 个用户字段、22 个派生字段、55 个文件键、环境与运行时开关、36 份默认 JSON。逐项记录默认来源、优先级和消费位置，列出重复项与待决定事项。
- [x] 1.2 已迁移[运行策略、工具时限、限额与索引批量](CONFIG_OWNERSHIP.md#切片对应关系)。7 组 29 项限额统一取值，覆盖超时、并发和排队。复核模型重试、熔断、预算和缓存 TTL，修复[三个重试键的文件读写](CONFIG_OWNERSHIP.md#模型重试文件读写)。协议常量和展示文案沿用原有来源。
- [x] 1.3 六个切片已统一到[一次启动的只读快照](CONFIG_OWNERSHIP.md#一次启动的只读快照)。验证显式参数、文件、环境和默认值的优先级，保留旧文件分层入口。主实例和子代理沿用冻结的启动策略，[真实委派测试](../tests/unit/config/envSnapshotInjection.test.ts)覆盖环境隔离和默认审计下的子回合。
- [x] 1.4 已拆分[配置校验与装配职责](CONFIG_OWNERSHIP.md#配置校验与装配分工)。模型访问和预算沿用同一套切片规则，完整文件校验只投影一次。主实例和子代理共用默认身份与委派配置，各自复用冻结的配置分区。已核对宿主缺省、记忆治理、文件与 SDK 预算差异。
- [x] 1.5 已按[旧键兼容表](CONFIG_OWNERSHIP.md#旧键兼容)逐项核对 28 个别名、13 个目标字段的转换、冲突与错误值，补齐 36 份默认文件的实际引用和[保留条件](CONFIG_OWNERSHIP.md#保留范围与移除条件)。安全默认值保留。
- [x] 1.6 已补[启动拒绝与来源](CONFIG_OWNERSHIP.md#启动拒绝与来源)。非法类型、越界、跨字段冲突与错误安全档位拒绝启动。非安全数字回退记录来源，启动摘要和续跑策略变更不写入原始配置。
  - 5.6 [包外 JavaScript 测试](../tests/contract/sdkPackage.test.ts)已复现并验证修复。`AttestKernel.create` 按 `AttestConfig` 可写字段校验，`unknownKey` 和仅派生字段返回 `CONFIG_ERROR`，合法端口仍可注入。
- [x] 1.7 [配置一致性检查](../scripts/configOwnershipCheck.ts)覆盖用户、派生、文件、环境、限额、别名和默认数据，核对实际读取点和相关测试入口。已集中选择重基所需的声明值，删除模型和预算重复写回，保留非正预算的 SDK 兼容转换及独立装配入口必需的缺省。

## 阶段 3 遗留 · 模块边界和装配

- [x] 3.1 主运行时与子代理共用[模块清单](../src/kernel/composition/moduleManifest.ts)，子代理跳过可选的评测计量。[组合测试](../tests/unit/moduleComposer.test.ts)核对具名端口、必需和可选依赖、安装顺序、重复、缺失及未知配置。[运行时测试](../tests/unit/runtimeDispose.test.ts)验证启动失败释放资源并保留原错误。
- [x] 3.2 [模块依赖矩阵](ARCHITECTURE.md#模块依赖矩阵)覆盖类型导入、内部路径穿透和模块聚合后的环。`arch:check` 逐条核对[存量](../scripts/module-dependencies.baseline.txt)，拒绝新增违规，核心具体依赖为零。[反例](../tests/unit/moduleDependencyMatrix.test.ts)覆盖等量替换、已修复依赖回流及文件无环时的模块环。文件和模块在运行时及合并类型后均无环。
- [x] 3.3 [回执链](modules/audit-receipts.md)复用规范摘要，锁定签发方与入队动作。[签名测试](../tests/contract/receiptSignatureV2.test.ts)核对序号、前哈希、签名字节、锚定与拒绝后续写。[会话测试](../tests/unit/agentSessionResourceCleanup.test.ts)确认必需观察失败仍保存已执行工具的成对事件，释放会话并上报失败。
- [x] 3.4 [模型访问](modules/model-access.md)列明注册表、端点预设、费率预算、取消、HTTP 与 SSE 的分工。保留协议独立解码。[包外演练](../tests/fixtures/sdk-consumer/modelRegistry.mjs)通过注册表创建新模型端口并完成一轮任务，无需改核心或中央配置，文件配置仍限内置标识。
- [x] 3.5 [协议宿主](modules/protocols-host.md)核对 MCP 客户端与服务端、A2A 任务、AG-UI 和工作台 HTTP 事件流。[ACP 双向流](../tests/integration/acpStdioKernel.test.ts)接入真实会话并续跑。工作台通过具名装配取得宿主端口，[依赖检查](../tests/unit/moduleDependencyMatrix.test.ts)拒绝直接引用安全实现。
- [x] 3.6 [清单](../src/kernel/composition/moduleManifest.ts)通过六个模块各自的仓内入口装配[策略安全](modules/policy-safety.md)、[工具](modules/tools.md)、[上下文记忆](modules/context-memory.md)、[存储](modules/persistence.md)、[扩展自治](modules/extensions-autonomy.md)和[评测运维](modules/evaluation-ops.md)。[分模块契约](../tests/unit/capabilityPorts.test.ts)覆盖端口缺失、实例隔离及子代理计量边界。既有跨模块引用与环继续按 3.2 收减。

## 阶段 4 遗留 · 主循环与扩展

- [x] 4.1 [单步装配](modules/runtime-core.md)按模型调用、上下文、工具执行、安全证据和结果处理分别绑定端口，明确会话、预算和流式观察的归属。生产装配移除条件展开，`StepRunnerDeps` 仅保留给旧 `/runtime` 单参数入口。[两轮会话测试](../tests/unit/stepAssembly.test.ts)核对重建与复用，[旧入口测试](../tests/unit/stepFinalizeTools.test.ts)核对收尾与工具声明。
- [x] 4.2 [回合执行](modules/runtime-core.md)按会话、回合和工具批次划分状态。Agent 与 AgentStepAssembler 分开绑定常驻依赖和本轮输入，[会话测试](../tests/unit/agentSessionResourceCleanup.test.ts)核对同名会话的验证失败记录隔离与计量失败不重复入账。[回合进度](../tests/coverage/wave6/core/turnRunner.coverage.test.ts)逐轮重建重试额度与费用基线，保留预算通知顺序。[工具取消](../tests/unit/toolCancellationFlush.test.ts)覆盖审批、能力确认和执行前钩子，按模型顺序提交已完成的配对。
- [x] 4.3 [工具包贡献](modules/tools.md)取代 `ConfigToolRegistry` 集中注册。[安装契约](../tests/unit/toolPackages.test.ts)验证重名拒绝和派生任务的诊断、自验顺序。[注册回归](../tests/coverage/wave2/assembly-memory/configToolRegistry.coverage.test.ts)核对条件启用、同名覆盖、延迟暴露与搜索。落盘、状态修改、联网、只读、审批、计划模式和串行屏障仍按各自规则执行。
- [x] 4.4 [核心端口](modules/runtime-core.md)由组合根按类型绑定。容器移到组合层，字符串服务名保留给[扩展接口](modules/extensions-autonomy.md)。插件直接读取与订阅共用受限视图，不能抢注或替换宿主工具和沙箱。[浏览器、LSP 和媒体](modules/tools.md)按首次需要加载对应实现，[评测摘要](modules/evaluation-ops.md)只随报告加载。[包外测试](../tests/contract/sdkPackage.test.ts)核对加载时机、取消及缺依赖行为。
- [x] 4.5 [三项扩展演练](API_CONSUMERS.md#三项扩展演练)记录模型提供方、目录工具包和问答协议的文件清单及测试数。三项均未改核心、中央配置或中央注册表，没有新增公开导出。核对重复注册、缺依赖、审批和权限拒绝、调用结果配对与协议卸载。

## 阶段 0、6 与最终验收

- [x] 0.1 [主责岗位与存量](CONVERGENCE.md#模块责任与依赖基线)已关联依赖矩阵、[配置字段](CONFIG_OWNERSHIP.md#字段复核基线)与[静态服务](STATIC_REVIEW.md#责任归属)。[历史复核](CONVERGENCE.md#历史复核)列出四份归档的提交与检查结果，原审计未提交部分无法精确还原。[原工程验证记录](CONVERGENCE.md#验证记录)保留失败项，完整验收仍见 6.2。
- [x] 0.2 [同机对照](PERFORMANCE_BASELINE.md)记录冷导入、单步回合、内存、类型与行为检查的中位数、p95 和容差。20 轮配对确认共享索引保留到最后一个引用释放。两版行为均为 40/40。副本编译条件、冷导入尾部波动和启动堆增量已单列，完整验证仍见 6.2。
- [x] 6.1 [合并请求模板](../.github/pull_request_template.md)按[模块分工](CONVERGENCE.md#模块变更评审)记录提供方与消费方的实际意见。[接口记录](CONVERGENCE.md#接口变更记录)以 A2A 导入迁移为例，[门禁评审](CONVERGENCE.md#门禁评审)列出回归、反例和维护成本。[三套扩展示例](API_CONSUMERS.md#三项扩展演练)分项及合并复测均通过。
- [x] 6.2 [原工程完整验证](CONVERGENCE.md#阶段-62-原工程验收)退出 0。安全、并发、压缩、回执和协议契约通过，16 个变异全部检出，24 项压力测试通过。维持原门槛，函数覆盖率 99.08%，分支 98.04%。隔离副本的性能对照单列于 0.2。
- [ ] 6.3 [按方案 14.3 逐项验收](CONVERGENCE.md#阶段-63-架构验收)后暂不转入常规维护。三项扩展演练和[文件及模块拆环复核](CONVERGENCE.md#63-拆环复核)通过。仍需收敛内部路径引用，处理[插件指标共享与静态清空](STATIC_REVIEW.md#隐藏状态)。后续连续 2 至 3 个真实功能 PR 须验证无需改核心或中央装配，并对照改动范围、测试成本、冷启动和回合延迟。
