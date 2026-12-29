# 架构优化待办与验收

此前以 `b59b5b36` 为对照，`8f2673e2` 在原工程的 [`npm run verify` 整链通过](CONVERGENCE.md#提交前完整验证)。插件指标已按宿主隔离，注册表的索引和下载共用创建时的响应上限。文件环、模块环、跨模块内部路径引用和核心对具体实现的依赖仍为 0。[最终验收](CONVERGENCE.md#阶段-63-架构验收)仍缺连续真实功能 PR 的对照证据。

## 后续工作

任务按执行条件排列，编号沿用[优化方案](../ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md)的阶段划分。按[模块责任表](CONVERGENCE.md#模块责任与依赖基线)分工。勾选时附上对应提交或 PR、验证环境、命令、退出码和未覆盖范围。复核项可以凭证据确认保留。

### 本轮实现与复核

[本轮验证记录](CONVERGENCE.md#本轮工作树验证)列出基线、环境、命令、结果和未覆盖范围。以下勾选限于本轮已验证的范围。

- [x] 2.8 **隔离插件运行指标**。[加载器](../src/kernel/plugin/installedPluginLoader.ts)持有独立计数器。同名插件并行加载各计一次，进程诊断增加两次。模拟崩溃重启后只累加所属宿主的计数。测试不再依赖静态清空。[旧诊断入口](STATIC_REVIEW.md#隐藏状态)按 5.5 保留。
- [x] 5.9 **同步编码规范**。[仓库规则](../AGENTS.md)、[项目技能](../.agents/skills/coding-style/SKILL.md)与[随包技能](../defaults/skills/harness-core.json)同步配置、模块和宿主的实际入口。已注明现有门禁的检查范围及仍需人工核对的内容。
- [x] 2.9 **复核共享状态**。[复核表](STATIC_REVIEW.md#隐藏状态)记录表达式、时区、目录、分词缓存的容量和失效、运行时网络资源的释放与恢复，以及同一毫秒内两个事件工厂生成 200 个标识的结果。
- [x] 1.8 **固定插件注册表上限并盘点环境读取**。[注册表测试](../tests/coverage/wave2/plugin-media/registrySourcesShared.test.ts)验证默认、非法、超限、独立实例及创建后环境变化。其余读取按[调用位置](CONFIG_OWNERSHIP.md#适配器环境读取复核)分类，策略迁移见 1.10。
- [x] 5.10 **补行为测试并复核覆盖率豁免**。五项[配置直接测试](../tests/unit/config/configConsumers.test.ts)替代原来的间接证据。注入缺失的模型端点后可稳定验证装配拒绝，撤销两条豁免。剩余 333 条按[类别和移除条件](adr/ADR-008-coverage-evidence.md#豁免与后续调整)保留，未降低门槛。
- [x] 0.3 **复测当前工作树性能**。[两轮各 20 对样本](PERFORMANCE_BASELINE.md#工作树复测)覆盖冷导入、首回合、预热回合、两步任务、长会话和内存。第二轮使用等长目录，单列内核构造时间。首轮首回合与两步任务的 p95 增幅未重现，长会话 p95 在两轮中方向相反。后续由 6.3 跟踪慢回合，不能据此判定性能稳定。

- [x] 1.9 **核对内核交付的限额与可用配置**（仅内核范围）。[包外配置契约](../tests/fixtures/sdk-consumer/config.mjs)与[SDK 配置拒绝负例](../tests/contract/sdkPackage.test.ts)核对 HTTP 与预览配置传递、优先级、边界及未知字段拒绝。[配置归属表](CONFIG_OWNERSHIP.md#启动拒绝与来源)记录当前校验与移除结果；旧限额夹具和 `ResolvedConfig.crispr` 已删除，限额解析行为由[配置校验测试](../tests/coverage/config/configValidation.test.ts)覆盖。
  - 原计划中的服务端实际执行效果不在本次内核验收范围内，未认定超时、请求体、缓存和连接控制已生效。见[1.9 验证记录](CONVERGENCE.md#19-内核限额契约)。

- [x] 1.10 **迁移其余适配器策略读取**。Shell、抓取、浏览器、沙箱与插件按各自的创建环境保留策略，延后执行自检和辅助推理时沿用原值。启动时校验开关、档位、超时和端口。保留显式调用限制、子进程投影与凭据边界。见[读取复核表](CONFIG_OWNERSHIP.md#适配器环境读取复核)和[验证记录](CONVERGENCE.md#110-适配器策略隔离)。

### 随模块迁移推进

- [x] 4.6 **将本批装配规则移回所属模块**。前批[模型装配](modules/model-access.md)已统一定价与缺省适配器标识，重试保留在熔断内层，预算仍在外层。本批从 [ConfigFactory](../src/kernel/config/configFactory.ts) 移出策略路径、授权、出站规则、记忆作用域、语义召回和附件存储判断。
  - 父子代理共用 [13 项继承字段](CONFIG_OWNERSHIP.md#配置校验与装配分工)和同一份能力台账。另一宿主独立建账。[真实委派测试](../tests/unit/config/configConsumers.test.ts)覆盖策略文件只在启动时读取、子代观察影响父级、宿主之间隔离。保留[内置工具安装顺序](../src/kernel/composition/tools/builtinTools.ts)与具名导出。见[本批验证记录](CONVERGENCE.md#46-代理装配职责)。
- 旧配置键别名已删除，解析、bundle 补丁与工作区信任过滤只接受规范键；[配置归属](CONFIG_OWNERSHIP.md#启动拒绝与来源)记录最终口径。

### 结构优化后续（CR 2026-12-25）

[首批改动](CONVERGENCE.md#2026-12-26-结构优化复核)已提交为 `2359597a`，[第二批](CONVERGENCE.md#2026-12-26-第二批结构优化)已提交为 `767fe83f`。[第三批](CONVERGENCE.md#2026-12-26-第三批结构优化)已推送至 `3bdd9a12`。[第四批](CONVERGENCE.md#2026-12-26-第四批结构优化)已推送至 `60034718`。[第五批](CONVERGENCE.md#2026-12-26-第五批结构优化)已推送至 `90a77a6e`。[第六批](CONVERGENCE.md#2026-12-26-第六批结构优化)已推送至 `a8b9da44`。[第七批](CONVERGENCE.md#2026-12-26-第七批结构优化)已推送至 `92965ebc`。[第八批](CONVERGENCE.md#2026-12-26-第八批结构优化)已推送至 `cb228f08`。[第九批](CONVERGENCE.md#2026-12-26-第九批结构优化)已推送至 `b5be7476`。[第十批](CONVERGENCE.md#2026-12-26-第十批结构优化)已推送至 `f503cc93`。[第十一批](CONVERGENCE.md#2026-12-26-第十一批结构优化)已推送至 `82c7d928`。[第十二批](CONVERGENCE.md#2026-12-28-第十二批结构优化)已推送至 `3012e009`。[第十三批](CONVERGENCE.md#2026-12-28-第十三批结构优化)已推送至 `0d9c98c6`。[第十四批](CONVERGENCE.md#2026-12-28-第十四批结构优化)已推送至 `b30dc364`。[第十五批](CONVERGENCE.md#2026-12-28-第十五批结构优化)已推送至 `b2f88c7a`。[第十六批](CONVERGENCE.md#2026-12-28-第十六批结构优化)已推送至 `1e88a547`。[第十七批](CONVERGENCE.md#2026-12-28-第十七批结构优化)已推送至 `416a7b35`。下列进度见[第十八批复核](CONVERGENCE.md#2026-12-28-第十八批结构优化)。历史条目的数字只对应当时的提交。

- [x] CR-1 **收敛公共工具层**。摘要和归档移至存储，审计尾读归回执，头尾裁剪归基础层。子进程、验证命令、原子写入与归档改用实例。`kernel-util` 登记的静态 I/O 例外已由 8 降至 0。三方合并和检索条数上限归工具，频谱与候选过滤归上下文。行和字符共用同一套差分与拼接规则。上下文构造与压缩的 31 个文件已归上下文模块。第九批逐项核对剩下的 164 个文件，把 39 个单模块使用的文件迁回所属模块。`kernel-util` 从最初的 210 个 TS 文件减到 110 个，含类型在内已不依赖核心。[保留清单和后续顺序](CONVERGENCE.md#第九批改动与复核)。
- [x] CR-2 **迁移可调配置并拆分校验**。第三批迁移上下文、审批、审计 13 项。第六批迁移主任务步数、回合预算、原生工具与工作区技能，移除旧数字字段表。第十批将 10 个安全项迁入访问策略和工具防护切片，文件继续只接受其中 5 个配置段。第十一批迁移记忆作用域、上下文策略、检索和语义召回。第十二批迁移插件、演化奖励和能力策略。第十三批迁移工具延迟加载、读缓存、决策和媒体设置。第十四批迁移推理档位、模型路由和路由价格，确认遥测由宿主注入。[原清单 65/65 项已完成](CONFIG_OWNERSHIP.md#sdk-可调字段的复核范围)，其中 64 项可调配置均有切片，1 项为服务端口。配置消费检查覆盖 87 个不同字段名。
- [x] CR-3 **测试分层与白盒收敛**。本地使用 `npm run test:fast`，提交前保留完整 `npm run verify`。已核对两片的并集和交集。MCP 使用真实流，进程终止器按实例接收平台操作，调度测试在存储边界模拟失败。压缩测试通过重建结果和缓存占用量验证行为。租约、损坏文件和 7 处构造器断言已复核，修复了未认领任务被续租的问题。[文件工具和自主任务测试](CONVERGENCE.md#第十五批改动与复核)已改为检查公开入口、磁盘状态与运行日志。[核心执行测试](CONVERGENCE.md#第十六批改动与复核)已从公开入口验证工具结果、截断续写、回合记忆与检查点恢复，修复续写重复发送前文和推理片段丢失。[核心循环测试](CONVERGENCE.md#第十七批改动与复核)已从工具入口验证取消与监听清理，修复启动时取消后工具错误无人处理的问题，并核对审批摘要和快照淘汰顺序。[本地检索测试](CONVERGENCE.md#第十八批改动与复核)已从公开入口验证重复清空、回填和替换，并逐次与全量重建比较排名和得分。[第十九批](CONVERGENCE.md#第十九批改动与复核)完成媒体、协议、执行、存储、锁及插件测试迁移。`node scripts/testWhiteBoxCheck.ts` 可识别的私有或受保护成员命中从 103 处降至 0 处。测试中的 `as unknown as` 累计从 1069 处降至 849 处。[分片与进程复用实测](CONVERGENCE.md#第十九批验证)后保留默认文件隔离。
- [x] CR-4 **审计契约微文件**。诊断、持久化恢复、RPC 校验和自主任务的 11 个内部类型已迁回使用模块，频谱类型归上下文。第八批逐项复核了剩余 14 个候选，移出或删除 8 个，保留调度、追踪和向量检索的 6 个契约。现有 819 个 TS 契约文件，313 个小于 500 字节。[判定依据与范围](CONVERGENCE.md#第八批改动与复核)。
- [x] CR-6 **拆分五个启动、审计与协议服务大类**。`2359597a` 已分别拆出能力读取、遥测选择、执行图复核、审计窗口读取和审批弹窗。第二批继续分离配置准备、端口安装与插件加载，启动装配类最长方法由 142 行降到 96 行。启动失败回收、宿主监听顺序和接口快照见[第二批验证](CONVERGENCE.md#第二批验证)。
- [x] CR-8 **减少静态 I/O 与覆盖率豁免**。[最后四个入口](STATIC_REVIEW.md#最后四个入口的迁移)已改由实例执行，整类 I/O、混合类静态 I/O 成员和可变静态字段的例外均为 0。覆盖率豁免从 333 条逐批降至 316 条，本批再撤销 33 条，剩 283 条仍按[移除条件](adr/ADR-008-coverage-evidence.md#豁免与后续调整)跟踪。[验证记录](CONVERGENCE.md#第二十批验证)。
- [x] CR-9 **子路径签名门禁或收敛承诺**：`api:check` 已按 `package.json#exports` 的 13 个显式源码入口（顶层 + 12 个具名子路径）逐个核对导出、类型与值和可达声明；`scripts/api-golden.json` 记录 13 入口 / 594 个导出 / 2450 条声明（顶层 60 符号、610 声明不变），同名声明以 `Name#2` 保留两份。入口增删与签名漂移均失败，需显式更新快照并记录迁移说明。顶层 SDK 仍是唯一稳定兼容承诺，子路径有快照门禁但不单独承诺兼容。验证见 `docs/CONVERGENCE.md` 的「公开入口签名门禁（CR-9）」记录。`docs:modules:check` 已在本轮并入 `verify:surface`。

### 需要发布或真实需求

- [x] 5.5 **删除已到期复核的旧公开入口**（架构与接口维护者）。[四个入口](API_CONSUMERS.md#已退役入口)的包导出与源码已删除（`949202e5`）；不再保留兼容转发或兼容期。保留 [14 条 exports](API.md#已退役入口alpha66-之后)，实际读取只有保留入口。包外配置与安全契约见[契约测试](../tests/contract/sdkPackage.test.ts)，旧入口不存在由 `api:check`、`boundary:check` 与保留入口测试核对。
  - 旧配置键别名与未消费 CRISPR 类型也已删除（`9e37aa20`）。输出与 HTTP/预览限制、配置字段和来源在[配置归属](CONFIG_OWNERSHIP.md#启动拒绝与来源)中核对，相关配置、补丁和信任测试均已改为规范键与非规范键拒绝负例。

- [ ] 6.3 **用真实功能 PR 验证架构改造成效**（架构负责人及变更双方）。[三项扩展演练](API_CONSUMERS.md#三项扩展演练)已通过。另需连续 2 至 3 个真实功能或扩展 PR，证明无需改动核心、中央配置或中央装配。
  - 2026-12-28 已[复核第 1 至 21 号 PR](CONVERGENCE.md#真实功能-pr-复核)。工作流功能早于本轮架构改造，其余为依赖或 CI 更新。当前符合条件的样本为 0。下一份真实功能 PR 先记录对照提交和基线耗时，再按以下条件复测。
  - 每个 PR 在[评审模板](../.github/pull_request_template.md)中记录链接、对照提交、改动文件及测试数量、核心与注册表差异、两版验证耗时，以及按 0.3 同机测得的冷启动、回合延迟和内存变化。[换序复测](PERFORMANCE_BASELINE.md#8f2673e2-慢回合复测)未复现首轮的长会话 p95 增幅。保留慢回合及所在进程，分开核对启动堆占用和会话堆增量。发现恶化时保留失败记录，先定位原因并复验。
  - 取得连续 PR 对照后，按[优化方案](../ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md)第 14.3 节逐条更新[验收结论](CONVERGENCE.md#阶段-63-架构验收)，记录验收版本与对应的原工程完整验证结果。仍处于兼容期的接口继续按 5.5 跟踪。

## 已确认的基础

首次盘点使用 `cf0f71ce`。下文保留各批次验收记录，勾选只代表该行范围已通过。仍需处理的事项统一列在[后续工作](#后续工作)。

- [x] 阶段 0 已有 [ADR-001 至 ADR-007](adr/README.md)，覆盖模块、配置、静态方法、公开接口、门禁和同步边界。
- [x] 阶段 1 已有配置组合器、成本预算和模型访问切片。语料缓存的环境配置另由启动层解析。
- [x] 阶段 2 已迁移语料遍历、索引、缓存 TTL 和工作区技能发现。已修复清理后旧任务重新填入索引。
- [x] 阶段 4 的核心具体依赖检查已归零。按文件检查的运行时循环和跨层违规也已归零。
- [x] 阶段 5 已把体量指标改为观察项，冻结运行时宽入口并移除 10 个无生产调用方的内部转发文件。

## 阶段 5 公开接口、门禁和测试

- [x] 5.1 [顶层 SDK](../src/index.ts) 已改为显式具名导出，区分类型和值。`api:check` 核对原有 60 个符号一致。
- [x] 5.2 `api:check` 已按[存量清单](../scripts/api-wildcards.json)检查通配转发。覆盖等量替换、类型转发、命名空间别名、重复和退役后重新加入。见[快照校验](../tests/unit/apiSurfaceGate.test.ts)和[入口变异测试](../tests/unit/gateMutation.test.ts)。
- [x] 5.3 [签名快照](../scripts/api-golden.json) 已按稳定入口记录导出名、类型与值和可达声明。`api:check` 检查参数、返回值、泛型、重载、可选性和公开类型变化，报告新旧行。见[回归用例](../tests/unit/publicSignatures.test.ts)和[迁移说明](API.md)。
- [x] 5.4 [仓内使用情况与迁移顺序](API_CONSUMERS.md)已覆盖 README、宿主示例、集成和契约测试，区分稳定 SDK、候选扩展 SPI 和内部代码。模型注册沿用 `/adapters` 具名接口，仓内测试替身不发布。

### 宽入口迁移记录

5.5 已完成以下十三批迁移与复核。剩余工作及移除条件见[需要发布或真实需求](#需要发布或真实需求)。

  - 首批已将四个入口的 18 处通配转发改为具名导出，示例和测试优先使用顶层或 `/mcp`。
  - 第二批已迁移[三个宿主示例](../examples/host-integration/README.md)。租约和工作流走 `/embed`，检查点迁移走 `/maintenance`。JSONL、SQLite 和自定义存储共用实例租约，保留旧静态方法以兼容存量宿主。
  - 第三批已核对恢复、中断和会话完整性测试。[中断恢复契约](../tests/contract/interruptResume.test.ts)只经顶层 SDK 验证重启后的批准、拒绝、改参和无效裁决。保留原有 20 个[内部用例](../tests/unit/interruptResume.test.ts)。会话完整性测试仅为旧租约兼容保留 `/runtime`。
  - 第四批已将[身份委托契约](../tests/contract/delegationWiring.test.ts)迁到 `/receipts`。保留 `/adapters` 的旧身份导入，签发、验签和工具授权逻辑不变。
  - 第五批已迁移 `PendingRequest` 和 `McpInputRequest` 的测试引用，分别复用顶层 SDK 和 `/mcp` 的现有类型。原类型导出保留，`/contracts` 在契约测试中仍有 `MemoryExtractorPort` 一处引用。
  - 第六批已将 [A2A 协议和名片验证](../tests/contract/a2aProtocolContract.test.ts)迁至 `/embed`，服务句柄由 `AttestKernel.serveA2a` 推导。旧入口两处通配转发已改为具名导出，保留兼容性覆盖。
  - 第七批改用 `/tools` 的构造参数类型，`/contracts` 曾改为具名导出；该入口与后续过渡承诺最终在 2026-12-25 全部删除，见[退役清单](API_CONSUMERS.md#已退役入口)。
  - 第八批曾将 `/runtime` 的 116 处通配转发改为具名导出。该入口与旧导入兼容已删除；租约互斥、恢复守卫和字段归并仍通过[恢复守卫测试](../tests/unit/durableResumeGuard.test.ts)与[租约集成测试](../tests/integration/sessionIntegrity.test.ts)验证。
  - 第九批曾将 `/adapters` 的 44 处通配转发改为具名导出，保留全部 113 个名称。[模型注册测试](../tests/unit/modelAdapterRegistryInjection.test.ts)已覆盖从公开入口查询规格并创建模型。
  - 第十批曾将 `/protocols` 的 14 处通配转发改为具名导出，保留全部 140 个名称。[兼容测试](../tests/coverage/wave4/receipts-evolution/zero/rootEntries.zero.test.ts)覆盖与 `/mcp` 和 `/embed` 共用的 8 个导出。
  - 第十一批已将 [`/agui`](../src/agui.ts) 改为具名导出，保留全部 41 个名称。事件映射、事件流、协议一致性和 HTTP 服务测试均通过该入口调用。
  - 第十二批已将 [`pluginRegistry.ts`](../src/kernel/plugin/pluginRegistry.ts) 和 [`registrySources.ts`](../src/kernel/plugin/registrySources.ts) 改为具名导出，保留 `/runtime` 的插件注册接口。`src` 通配转发已清零，[存量清单](../scripts/api-wildcards.json)保留空数组，继续检查新增转发。
  - 第十三批已复核四个入口的发布记录与保留原因。修复 `/embed` 工作流缺少默认子任务运行时的问题。[工作流宿主契约](../tests/unit/workflowHostBinding.test.ts)验证当前保留入口与自定义绑定；旧别名迁移用例已删除，旧入口不再承诺。历史节点见[5.5 复核](CONVERGENCE.md#55-旧入口迁移复核)。

### 契约、测试与文档

- [x] 5.6 [包外契约测试](../tests/contract/sdkPackage.test.ts)已覆盖当前稳定 SDK 的配置和安全拒绝，以及扩展失败与回执复核。四组用例共用包加载和进程清理逻辑。保留迁移所需的行为测试，随模块迁移逐步合并只检查路径或实现细节的重复用例。
  - 首批已补[顶层 SDK 配置契约](../tests/contract/sdkPackage.test.ts)。[包外宿主](../tests/fixtures/sdk-consumer/config.mjs)检查默认值、显式零值优先级、记忆范围规范化、预算和模型重试非法值拒绝。未知键问题见 1.6。
  - 第二批模型扩展注册的包外演练已随旧公开入口删除；保留[模型注册实例测试](../tests/unit/modelAdapterRegistryInjection.test.ts)覆盖同名拒绝与错误隔离。
  - 第三批已补[回执签发与复核](../tests/fixtures/sdk-consumer/receipts.mjs)。包外宿主通过 `/receipts` 验证 JSON 传递后的回执和签名摘要，覆盖缺少信任根、中间回执被改、尾条丢失。3.3 已将生成的签名密钥转换为 Node `KeyObject`，在 Node 24.22.1 下复核公钥导出。
  - 第四批已补[安全拒绝](../tests/fixtures/sdk-consumer/safety.mjs)。全放行审批与直通沙箱组合在未明确确认风险时返回 `CONFIG_ERROR`。缺省审批、询问无人应答、审批放行但沙箱拒绝时，工具均未执行。审批和沙箱都放行时只执行一次。每次调用都按调用标识配对一条结果，回合正常结束。
- [x] 5.7 已补[端口失败与运行实例隔离契约](../tests/contract/runtimePortFailures.test.ts)、[审批](../tests/property/approvalPriority.property.test.ts)与[存储](../tests/property/storageAppend.property.test.ts)属性测试及关键域变异守卫。[豁免索引](../defaults/v8-ignore-index.json)逐项绑定代码、责任目录、依据与移除条件。无豁免对照和分层调整前的等效判据见 [ADR-008](adr/ADR-008-coverage-evidence.md)。覆盖率范围和门槛保持不变。
- [x] 5.8 已对齐[架构](ARCHITECTURE.md)、[API](API.md)、[运维](OPERATIONS.md)、[发布](RELEASE.md)和[收敛基线](CONVERGENCE.md)。[模块手册](modules/README.md)列出责任、不变量、入口、配置与测试。`npm run docs:modules` 生成索引和引用统计，`npm run docs:modules:check` 校验一致性。历史记录归入 [ADR](adr/README.md) 与[变更记录](../CHANGELOG.md)。

## 阶段 2 静态服务

- [x] 2.1 已复核[静态例外清单](../defaults/impure-static-allowlist.json)中的 52 个 I/O 候选类和 10 个可变字段，逐项记录责任方、保留原因和移除条件。[复核记录](STATIC_REVIEW.md)列出混合类、间接读写、时间、随机和隐藏缓存。后续按 2.2 至 2.7 迁移和验证。
- [x] 2.2 已拆分[插件包读取](../src/kernel/plugin/bundleReader.ts)与[纯解码](../src/kernel/plugin/bundleDecoder.ts)，私有源共用读取器。插件装载、目录探测和注册源传输已改用实例，撤销 4 项静态例外。[插件运行时内部契约](../tests/integration/pluginRuntimeInternals.test.ts)覆盖原有同步返回值、缺文件、损坏包、无清单及非法 JSON 拒绝。
- [x] 2.3 已复核 44 个候选类。配置与信任、启动与探测、评测、网络传输、工具风险规则和工作树等迁出 28 项，保留 16 个平台适配器，其中 2026-12-25 再迁出 `WorkerEntryUrl`、`FileReadLimit`、`SafePort` 三个入口，2026-12-26 再迁出 4 个文件读取及摘要入口，随后迁移进程、命令、归档及原子写入，第三批迁出进程树终止器，[最后三个 Worker 与服务登记](STATIC_REVIEW.md#最后四个入口的迁移)在 CR-8 完成迁移。[实例隔离测试](../tests/unit/runtimeServiceIsolation.test.ts)覆盖环境、授权记录、地址判定和锁释放。
- [x] 2.4 已核对并移除[全部 10 个可变静态字段例外](STATIC_REVIEW.md#24-共享状态)。两个沙箱共用可注销的退出监听，控制台策略按执行环境隔离，告警由日志实例去重。CRC 表和词典使用只读数据，工具文案复用目录校验结果。
- [x] 2.5 [审计与回执](STATIC_REVIEW.md#25-审计与回执)已分离时钟、工件读写和验证器。核对固定输入下的签名字节、篡改、过期、缺字段、锚定失败、写入失败及历史链拒绝，撤销 3 个静态类例外。
- [x] 2.6 已验证[实例隔离与释放](STATIC_REVIEW.md#26-实例隔离与释放)。覆盖指令缓存、请求指纹、索引池、重试和会话回卷。调度器、工作区协调器和引用图的测试使用独立实例，去掉进程级清空和原型覆写。
- [x] 2.7 已记录[静态成员的保留理由](STATIC_REVIEW.md#27-静态成员的保留理由)，[门禁](../tests/contract/impureStaticCheck.test.ts)对混合类按导入符号和成员名核对。现存混合静态 I/O 例外 0 类 / 0 成员；同签名静态薄入口委托显式实例，不承载 I/O 逻辑；新增静态成员需单独复核。

## 阶段 1 配置单一来源

- [x] 1.1 已补齐[配置归属表](CONFIG_OWNERSHIP.md)，覆盖 110 个用户字段、22 个派生字段、55 个文件键、环境与运行时开关、36 份默认 JSON。逐项记录默认来源、优先级和消费位置，列出重复项与待决定事项。
- [x] 1.2 已迁移[运行策略、工具时限、限额与索引批量](CONFIG_OWNERSHIP.md#切片对应关系)。7 组 29 项限额统一取值，覆盖超时、并发和排队。复核模型重试、熔断、预算和缓存 TTL，修复[三个重试键的文件读写](CONFIG_OWNERSHIP.md#模型重试文件读写)。协议常量和展示文案沿用原有来源。
- [x] 1.3 六个切片已统一到[一次启动的只读快照](CONFIG_OWNERSHIP.md#一次启动的只读快照)。验证显式参数、文件、环境和默认值的优先级，保留旧文件分层入口。主实例和子代理沿用冻结的启动策略，[真实委派测试](../tests/unit/config/envSnapshotInjection.test.ts)覆盖环境隔离和默认审计下的子回合。
- [x] 1.4 已拆分[配置校验与装配职责](CONFIG_OWNERSHIP.md#配置校验与装配分工)。模型访问和预算沿用同一套切片规则，完整文件校验只投影一次。主实例和子代理共用默认身份与委派配置，各自复用冻结的配置分区。已核对宿主缺省、记忆治理、文件与 SDK 预算差异。
- [x] 1.5 已按[旧键兼容表](CONFIG_OWNERSHIP.md#旧键兼容)逐项核对 28 个别名、13 个目标字段的转换、冲突与错误值，补齐 36 份默认文件的实际引用和[保留条件](CONFIG_OWNERSHIP.md#保留范围与移除条件)。安全默认值保留。
- [x] 1.6 已补[启动拒绝与来源](CONFIG_OWNERSHIP.md#启动拒绝与来源)。非法类型、越界、跨字段冲突与错误安全档位拒绝启动。非安全数字回退记录来源，启动摘要和续跑策略变更不写入原始配置。
  - 5.6 [包外 JavaScript 测试](../tests/contract/sdkPackage.test.ts)已复现并验证修复。`AttestKernel.create` 按 `AttestConfig` 可写字段校验，`unknownKey` 和仅派生字段返回 `CONFIG_ERROR`，合法端口仍可注入。
- [x] 1.7 [配置一致性检查](../scripts/configOwnershipCheck.ts)覆盖用户、派生、文件、环境、限额、别名和默认数据，核对实际读取点和相关测试入口。已集中选择重基所需的声明值，删除模型和预算重复写回，保留非正预算的 SDK 兼容转换及独立装配入口必需的缺省。

## 阶段 3 模块边界和装配

- [x] 3.1 主运行时与子代理共用[模块清单](../src/kernel/composition/moduleManifest.ts)，子代理跳过可选的评测计量。[组合测试](../tests/unit/moduleComposer.test.ts)核对具名端口、必需和可选依赖、安装顺序、重复、缺失及未知配置。[运行时测试](../tests/unit/runtimeDispose.test.ts)验证启动失败释放资源并保留原错误。
- [x] 3.2 [模块依赖矩阵](ARCHITECTURE.md#模块依赖矩阵)覆盖类型导入、内部路径穿透和模块聚合后的环。`arch:check` 逐条核对[存量](../scripts/module-dependencies.baseline.txt)，拒绝新增违规，核心具体依赖为零。[反例](../tests/unit/moduleDependencyMatrix.test.ts)覆盖等量替换、已修复依赖回流及文件无环时的模块环。文件和模块在运行时及合并类型后均无环。
- [x] 3.3 [回执链](modules/audit-receipts.md)复用规范摘要，锁定签发方与入队动作。[签名测试](../tests/contract/receiptSignatureV2.test.ts)核对序号、前哈希、签名字节、锚定与拒绝后续写。[会话测试](../tests/unit/agentSessionResourceCleanup.test.ts)确认必需观察失败仍保存已执行工具的成对事件，释放会话并上报失败。
- [x] 3.4 [模型访问](modules/model-access.md)列明注册表、端点预设、费率预算、取消、HTTP 与 SSE 的分工。保留协议独立解码。[模型注册实例测试](../tests/unit/modelAdapterRegistryInjection.test.ts)通过注入创建模型端口并覆盖配置、同名拒绝和隔离，无需改核心或中央配置；文件配置仍限内置标识。
- [x] 3.5 [协议宿主](modules/protocols-host.md)核对 MCP 客户端与服务端、A2A 任务、AG-UI 和工作台 HTTP 事件流。[ACP 双向流](../tests/integration/acpStdioKernel.test.ts)接入真实会话并续跑。工作台通过具名装配取得宿主端口，[依赖检查](../tests/unit/moduleDependencyMatrix.test.ts)拒绝直接引用安全实现。
- [x] 3.6 [清单](../src/kernel/composition/moduleManifest.ts)通过六个模块各自的仓内入口装配[策略安全](modules/policy-safety.md)、[工具](modules/tools.md)、[上下文记忆](modules/context-memory.md)、[存储](modules/persistence.md)、[扩展自治](modules/extensions-autonomy.md)和[评测运维](modules/evaluation-ops.md)。[分模块契约](../tests/unit/capabilityPorts.test.ts)覆盖端口缺失、实例隔离及子代理计量边界。跨模块内部路径引用和模块环已在[后续复核](CONVERGENCE.md#运行时核心与基础层解耦)中清零。

## 阶段 4 主循环与扩展

- [x] 4.1 [单步装配](modules/runtime-core.md)按模型调用、上下文、工具执行、安全证据和结果处理分别绑定端口，明确会话、预算和流式观察的归属。生产装配移除条件展开，`StepRunnerDeps` 只用于仓内测试适配，旧 `/runtime` 单参数入口已删除。[两轮会话测试](../tests/unit/stepAssembly.test.ts)核对重建与复用，[旧入口测试](../tests/unit/stepFinalizeTools.test.ts)核对收尾与工具声明。
- [x] 4.2 [回合执行](modules/runtime-core.md)按会话、回合和工具批次划分状态。Agent 与 AgentStepAssembler 分开绑定常驻依赖和本轮输入，[会话测试](../tests/unit/agentSessionResourceCleanup.test.ts)核对同名会话的验证失败记录隔离与计量失败不重复入账。[回合进度](../tests/coverage/wave6/core/turnRunner.coverage.test.ts)逐轮重建重试额度与费用基线，保留预算通知顺序。[工具取消](../tests/unit/toolCancellationFlush.test.ts)覆盖审批、能力确认和执行前钩子，按模型顺序提交已完成的配对。
- [x] 4.3 [工具包贡献](modules/tools.md)取代 `ConfigToolRegistry` 集中注册。[安装契约](../tests/unit/toolPackages.test.ts)验证重名拒绝和派生任务的诊断、自验顺序。[注册回归](../tests/coverage/wave2/assembly-memory/configToolRegistry.coverage.test.ts)核对条件启用、同名覆盖、延迟暴露与搜索。落盘、状态修改、联网、只读、审批、计划模式和串行屏障仍按各自规则执行。
- [x] 4.4 [核心端口](modules/runtime-core.md)由组合根按类型绑定。容器移到组合层，字符串服务名保留给[扩展接口](modules/extensions-autonomy.md)。插件直接读取与订阅共用受限视图，不能抢注或替换宿主工具和沙箱。[浏览器、LSP 和媒体](modules/tools.md)按首次需要加载对应实现，[评测摘要](modules/evaluation-ops.md)只随报告加载。[包外测试](../tests/contract/sdkPackage.test.ts)核对加载时机、取消及缺依赖行为。
- [x] 4.5 [三项扩展演练](API_CONSUMERS.md#三项扩展演练)记录模型提供方、目录工具包和问答协议的文件清单及测试数。三项均未改核心、中央配置或中央注册表，没有新增公开导出。核对重复注册、缺依赖、审批和权限拒绝、调用结果配对与协议卸载。

## 阶段 0、6 基线与验证记录

- [x] 0.1 [主责岗位与存量](CONVERGENCE.md#模块责任与依赖基线)已关联依赖矩阵、[配置字段](CONFIG_OWNERSHIP.md#字段复核基线)与[静态服务](STATIC_REVIEW.md#责任归属)。[历史复核](CONVERGENCE.md#历史复核)列出四份归档的提交与检查结果，原审计未提交部分无法精确还原。[原工程验证记录](CONVERGENCE.md#验证记录)保留失败项，完整验收仍见 6.2。
- [x] 0.2 [同机对照](PERFORMANCE_BASELINE.md)记录冷导入、单步回合、内存、类型与行为检查的中位数、p95 和容差。20 轮配对确认共享索引保留到最后一个引用释放。两版行为均为 40/40。副本编译条件、冷导入尾部波动和启动堆增量已单列，完整验证仍见 6.2。
- [x] 6.1 [合并请求模板](../.github/pull_request_template.md)按[模块分工](CONVERGENCE.md#模块变更评审)记录提供方与消费方的实际意见。[接口记录](CONVERGENCE.md#接口变更记录)以 A2A 导入迁移为例，[门禁评审](CONVERGENCE.md#门禁评审)列出回归、反例和维护成本。[三套扩展示例](API_CONSUMERS.md#三项扩展演练)分项及合并复测均通过。
- [x] 6.2 [原工程完整验证](CONVERGENCE.md#阶段-62-原工程验收)退出 0。安全、并发、压缩、回执和协议契约通过，16 个变异全部检出，24 项压力测试通过。维持原门槛，函数覆盖率 99.08%，分支 98.04%。隔离副本的性能对照单列于 0.2。
