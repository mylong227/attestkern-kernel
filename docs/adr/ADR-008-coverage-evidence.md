# ADR-008 维持覆盖率门槛，按契约复核豁免

- 状态为 Accepted，2026-12-21
- 责任方为运行时、策略、审计、持久化模块维护者与测试门禁维护者
- 延续 [ADR-005](ADR-005-gates-tests-and-budget-migration.md) 的风险门槛和 [ADR-006](ADR-006-port-boundaries-and-sync-semantics.md) 的同步约束

## 背景与决定

覆盖率只能说明哪些代码被执行。一次工具调用缺少结果、错误复用其他会话的状态，都会在执行了相关代码的情况下造成故障。
本轮保留 `vitest.config.ts` 的全局、目录和文件门槛以及原有统计范围。全局语句、行、函数均需达到 99%，分支需达到 98%。
下表是将来比较分层方案的基线。本决策没有授权降低任何门槛。

## 可复核证据

| 风险 | 宿主或属性测试 | 必须能发现的错误 |
| --- | --- | --- |
| 模型与工具端口 | `tests/contract/runtimePortFailures.test.ts` | 取消原因丢失、并行实例被误停、超时没有通知工具、审批或沙箱故障后仍执行 |
| 事件与配对 | `tests/property/hashEventLog.property.test.ts`、`tests/unit/metricsDenialFilter.test.ts` | 非法回卷、丢调用、丢结果、拒绝机读码缺失 |
| 压缩 | `tests/coverage/core/deterministicCompressor.coverage.test.ts` | 预算错位、重复内容处理漂移、短输入改变 |
| 回执 | `tests/property/receiptsConcurrency.property.test.ts`、`tests/contract/receiptSummary.test.ts`、`tests/contract/sdkPackage.test.ts` | 链序错误、尾条丢失、未查来源却报告已验签 |
| 审批 | `tests/property/approvalPriority.property.test.ts` | 拒绝被规则顺序覆盖、未授权的同词前缀命中 |
| 存储 | `tests/property/storageAppend.property.test.ts` | 前缀被替换、过期写者覆盖新事件、同名会话互相污染 |

运行 `npm run mutation:gate` 先验证原版守卫，再在临时副本逐个应用变异并移除守卫做反向检查。实际清单见 `MutationGate.SITES`，数量由[模块索引](../modules/README.md)生成。编译失败、依赖缺失和运行超时均不能作为有效证据。用 `npm run verify` 复核完整链路。

## 无豁免对照

2026-12-21，以 `487643fa` 加阶段 5.6 测试为输入，在 Windows、Node 24.22.1、npm 11.19.1 下按锁文件安装。
只在工程外副本把索引对应的指令替换成等长空格，以保留原行号。运行 `npm run build` 和
`npm run coverage -- --coverage.reporter=json --coverage.reporter=text-summary --coverage.reportOnFailure`。
7,877 项通过、3 项跳过。语句 99.18%、行 99.52%、函数 97.55%、分支 97.34%。
对照链退出 1，原门槛确实拦住了函数和分支缺口。

把 JSON 中语句、函数声明和分支的位置逐条对回原始范围。原有 407 条指令中，41 处已经覆盖或没有独立执行点，
同时删除相应的 3 个结束标记。取消等待与工作台事件流各移除一个占位函数。端口文件缺少第二行和候选树复制失败
增加真实输入的回归测试，再撤掉相应的 3 条指令。合计移除 49 条。保留项包括 130 处私有空构造器，
以及受前置条件、平台、端口和文件系统时序限制的路径。保留项仍有覆盖缺口。

## 本次验证记录

2026-12-21，原工作区按锁文件补齐依赖后，以相同 Node 和 npm 版本运行 `npm run verify`。
并发上限为 `VITEST_MAX_WORKERS=5`，未改变测试超时、覆盖范围和阈值。整链退出 0。
覆盖率测试 7,888 项通过、3 项跳过，压力测试 24 项通过。语句覆盖 47,030/47,312，分支覆盖
32,826/33,493，函数覆盖 8,771/8,858，行覆盖 43,173/43,327。分支和函数余量很小。
6 个关键域的 16 个变异均有指定守卫的失败用例。逐一移除守卫文件后，检查均能定位受影响的锚点。
以上是保留经复核豁免时的结果。无豁免对照使用改动前的输入，不能据此断言未来分层方案已经等效。

## 豁免与后续调整

`defaults/v8-ignore-index.json` 逐项登记文件、行、指令、目标代码、责任目录、类别、依据和移除条件。
`node scripts/v8IgnoreIndex.ts --check` 校验一一对应，`npm run drift:check` 同时检查总量上限。
只移动行号或删除指令后可执行 `node scripts/v8IgnoreIndex.ts --update`，再审查差异。未知目标、扩大范围、
重复位置、未闭合区间和缺少依据都须人工核实。不能用通配测试路径代替证据。

2026-12-24 复核时，[适配器注入测试](../../tests/unit/modelAdapterRegistryInjection.test.ts)给注册表提供未登记的端点，验证装配拒绝且不调用工厂。原先“单测不可构造”的前提已失效，移除 `ConfigBuilder` 该分支的开始、结束两条指令，登记数从 336 降至 334。其余条目继续按各自条件复核。

2026-12-25 将 `FileReadLimit` 改为实例服务并注入 `stat`，删除其原私有构造器的 1 条指令，登记数降至 333；同批 `WorkerEntryUrl` 改为纯路径规则、`SafePort` 改为注入端口分配器，均不再需要静态 I/O 豁免。其余条目继续按各自条件复核。

截至该批的 333 条指令均有责任目录、依据及移除条件。按指令计数，私有构造器 112 条、防御分支 156 条、端口注入 32 条、平台差异 11 条、I/O 边界 22 条。构造器有实际行为、上游约束改变、可稳定注入取消或平台和文件时序可复现时，分别补测后撤销。本次没有逐条复现全部历史条件。

2026-12-26 将 `SessionSummarySidecar` 和 `JsonlLines` 改为实例服务，移除两处私有构造器豁免。[分块尾读测试](../../tests/unit/hashInfrastructure.test.ts) 注入短读和提前结束，验证残行、回调失败和句柄关闭，撤销原先无法注入的读文件分支豁免。索引和上限同步降至 **330**，包括私有构造器 110 条、防御分支 156 条、端口注入 32 条、平台差异 11 条、I/O 边界 21 条。其余指令保留原移除条件。

2026-12-26 第二批撤销三处豁免。[会话存储](../../src/kernel/adapters/storage/jsonlStorage.ts)直接遍历分行结果，去除不可能出现的下标回退。[插件装配器](../../src/kernel/config/pluginStackAssembler.ts)通过实例接收加载器，删除私有构造器豁免。[维护巡检](../../src/kernel/maintenance/maintenanceRunner.ts)的启动和摘要共用清理计数，现有用例可覆盖没有会话报告的分支。索引和上限同步降至 **327**，包括私有构造器 109 条、防御分支 155 条、端口注入 32 条、平台差异 11 条、I/O 边界 20 条。

本批涉及的模型模块还保留三处特殊路径。Gemini 在工具配对后收到无标识响应需要先改变上游约束。`RequestStallGuard` 的已排队计时回调与释放竞争，`RetryingModel` 的取消发生在检查与监听注册之间。后两项需能稳定控制对应时序，普通超时和调用前取消用例无法替代。

2026-12-26 第三批撤销 4 条指令。[请求体读取测试](../../tests/coverage/wave2/protocols-derive/mcpHttpSupport.coverage.test.ts)复现监听器注册中断、断开与结束回调在同一轮执行，覆盖通用异常和重复完成防护。[进程树终止器](../../src/kernel/adapters/tool/shell/processTreeKiller.ts)在构造时选择信号实现，两个 POSIX 入口共用同一条进程组回退路径。默认依赖由实例装配，失败场景通过注入验证。索引与上限同步降至 **323**，私有构造器 109 条、防御分支 155 条、端口注入 30 条、平台差异 9 条、I/O 边界 20 条。

2026-12-26 第四批移除字符合并中的 5 条防御分支豁免。[行与字符共用的合并逻辑](../../src/kernel/adapters/tool/fs/merge/mergeEdits.ts)在建表前一次检查两侧上限，用循环边界保证表格下标有效，按排序后的连续区间推进游标。没有编辑时直接保留原文，同一点插入与边界相接由[回归测试](../../tests/unit/textCharacterMerge.test.ts)区分。检索条数上限原有的私有构造器记录随文件迁移。索引和上限降至 **318**，私有构造器 109 条、防御分支 150 条、端口注入 30 条、平台差异 9 条、I/O 边界 20 条。

2026-12-26 第五批移除两条豁免。[压缩游标编解码器](../../src/kernel/context/compaction/compactionStateCodec.ts)按实例保管指纹缓存，去掉空私有构造器。[文本缓存](../../src/kernel/context/compaction/deterministicCompressor/compressionTextCache.ts)按最近使用顺序遍历并移除旧键，去掉手动取下一条时的空迭代器防御分支。[缓存测试](../../tests/unit/deterministicCompressorCache.test.ts)验证超长键绕过缓存、连续淘汰和实例隔离。索引和上限降至 **316**，私有构造器 108 条、防御分支 149 条、端口注入 30 条、平台差异 9 条、I/O 边界 20 条。

2026-12-28，CR-8 从 316 条中撤销 33 条，索引与上限同步降至 **283**。保留私有构造器 106 条、防御分支 148 条、端口注入 8 条、平台差异 8 条、I/O 边界 13 条。逐项比对索引时，两个持锁守卫的代码相同，按各自在原方法中的位置核对行号，未改动适用范围或依据。

| 撤销原因 | 指令数 | 可复核的行为 |
| --- | ---: | --- |
| 隔离与沙箱 | 5 | 三个线程入口直接注入端口，线性内存逐项检查上限，[超时后的消息](../../tests/coverage/wave7/autonomy/isolation.coverage.test.ts)不改变首次结果。 |
| 语言服务 | 5 | [缺省启动参数、反向请求、打开与更新](../../tests/coverage/adapters/lspAdapters.test.ts)经连接验证。只用文档版本表记录打开状态，直接传递 Node 的 PID。 |
| 模型 | 2 | [已释放的超时回调](../../tests/coverage/wave3/models/modelHelpers.coverage.test.ts)不再中止请求，[退避期间取消](../../tests/coverage/wave3/models/modelWrappers.coverage.test.ts)阻止下一次调用。 |
| 补丁候选 | 7 | [两种执行模式耗尽预算、目录建链与清理失败](../../tests/unit/patchCandidatesStaging.test.ts)均可复现。两组区间各包含开始和结束标记。 |
| 语料索引 | 4 | [遍历器抛出非 Error 或缺少堆栈](../../tests/coverage/final2/core/corpusIndexFactory.coverage.test.ts)，同步和异步重建都拒绝返回半成品。 |
| 对照确认已有覆盖 | 3 | MCP 服务在已结束的响应上停止写入。[SDK 探测用例](../../tests/coverage/wave7/protocols/mcpSdkProbeResidual.coverage.test.ts)覆盖可选版本信息与向上查找到根目录。 |
| 浏览器与协议 | 7 | [CDP 请求缺少 URL 或判定失败](../../tests/coverage/adapters/browserAdapters.test.ts)、[MCP 缺少模板列表](../../tests/coverage/wave2/browser-mcp/sdkMcpClientAdapter.test.ts)与[异步连接地址](../../tests/coverage/wave2/browser-mcp/sdkMcpConnector.test.ts)有回归测试。AG-UI 请求体错误使用共享消息提取逻辑。 |

**本批无豁免对照**使用 Windows 上的 `540cd485` 归档。按[前述方法](#无豁免对照)仅在工程外将 316 条指令替换为等长空格。副本直接编译时无法创建输出目录，改用同一提交在原工程 `npm run build` 生成的产物，依赖复用该工程的安装。副本的覆盖率命令通过 8,098 项，跳过 3 项，语句 99.19%、行 99.51%、函数 97.84%、分支 97.40%。函数和分支低于现有门槛，命令退出 1。

按原行号逐项核对语句、函数声明与分支位置。3 条的执行点已有完整覆盖，另 313 条各有至少一个未命中位置。后者中有 30 条经本批修改或补测撤销。保留项的依据及移除条件仍由[逐项索引](../../defaults/v8-ignore-index.json)记录。[原工程验证](../CONVERGENCE.md#第二十批验证)使用实际交付的源码与阈值。

如需比较分层门槛，必须在同一提交、同一依赖与平台矩阵下并行评估新旧方案。
保留上述拒绝、取消、并发和变异反例，并逐项说明旧门槛会拒绝而新门槛会接受的变化。
只有关键域的检出能力不退化且新决策获批后才能调整。出现漏检时保留当前门槛。
