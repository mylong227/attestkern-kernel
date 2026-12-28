# 静态服务复核

以 `df3a7f7e` 为基线。阶段 2.1 完成了盘点，运行时代码保持原样。[例外清单](../defaults/impure-static-allowlist.json)逐项列出文件、类、字段、责任方、保留原因及移除条件。类级记录的编号对应[后续任务](OPTIMIZATION_BACKLOG.md)，混合类按具名成员登记。迁移时先固定对外行为，完成相应条件后删除该条。

## 机检范围与迁移进度

下表保留阶段 2.1 的初始分组。2.2 已从清单移除 `BundleCodec`、`PluginLoader`、`RegistrySourcesShared` 和 `PluginStackAssembler`，2.3 移除 28 个，2.4 移除 `BootstrapTexts` 和 10 个可变字段。2.5 再移除 3 个类；2026-12-25 又迁出 `WorkerEntryUrl`、`FileReadLimit`、`SafePort` 三个入口，当时剩余 **13 个 I/O 候选类、0 个可变字段**。2.7 新增混合类检查，另核对 **0 个混合静态 I/O 例外**（2026-12-25 累计迁出 37 个类的 47 个成员为实例方法；本批续迁 7 类 8 成员，保留 5 个同签名静态薄入口委托实例）。[仓库契约](../tests/contract/impureStaticCheck.test.ts)同时核对遗漏、过时记录和候选数量，允许完成迁移后同步删除对应记录。

| 接续任务 | I/O 候选类 | 可变字段 | 处理决定 |
| --- | ---: | ---: | --- |
| 2.2 插件 | 4 | 0 | 分离读包、加载和目录探测，保留字节解码及清单解析 |
| 2.3 平台、启动与运行服务 | 44 | 0 | 首次迁移 28 个，后续迁出 16 个，整类例外清零 |
| 2.4 共享状态 | 1 | 10 | 启动文案同时涉及读文件和缓存，两个条件分别核销 |
| 2.5 审计与回执 | 3 | 0 | 分离归档写入、时钟及密钥存储，保持签发顺序和同步拒绝 |
| 合计 | 52 | 10 | 以类或字段为单位，两列有重叠 |

`npm run impure:static:check` 扫描 `src` 下的非声明 TS 文件。现有口径把只有静态方法或静态函数属性且没有实例属性的具名类，与**同一文件**的指定 Node I/O 导入或转发关联。另查所有具名类未标 `readonly` 的静态属性，排除箭头函数和函数表达式。通过仅表示候选已登记。

- 原清单的 7 个目录和 15 个文件均已改为精确匹配。版本 2 要求文件、类名一致，字段还要匹配字段名。旧目录规则、空理由、空责任方、空移除条件均拒绝。类改名后原条目过时，新名称单独检查。[契约测试](../tests/contract/impureStaticCheck.test.ts)覆盖这些边界。

## 责任归属

`82df68b6` 和 `b6c05dfa` 使用相同的例外清单。按 [ADR-001 的归属规则](../scripts/lib/moduleDependencyMatrix.ts)复核后，清单的 `owner` 统一指[责任模块](CONVERGENCE.md#模块责任与依赖基线)。源码路径、类、具名成员、保留原因及移除条件均保持不变。

- 2026-12-26 迁出四个整类例外。`JsonObjectFile` 与 `JsonlLines` 使用实例读取，保留缺文件和读取异常各自的处理方式。会话摘要由 [JsonlStorage](../src/kernel/adapters/storage/jsonlStorage.ts) 持有独立的 [SessionSummarySidecar](../src/kernel/adapters/storage/sessionSummarySidecar.ts)。[审计窗口读取器](../src/kernel/receipts/auditLog/auditWindowReader.ts) 使用 [JsonlTailScanner](../src/kernel/receipts/auditLog/jsonlTailScanner.ts) 分块扫描，保留残行与文件截断标记。扫描器遇到回调异常仍关闭文件。
- 后续将 [AsyncChildProcess](../src/kernel/util/asyncChildProcess.ts) 与 [VerifyCommandRunner](../src/kernel/util/verifyCommandRunner.ts) 改为实例。验证命令由实例持有进程和定时器，Windows 终止命令完成后清理等待定时器。平台、信号和启动进程的替身通过构造器注入。
- [SessionArchiveLayout](../src/kernel/adapters/storage/sessionArchiveLayout.ts) 归存储模块，使用实例的文件操作与时钟。运维与遥测通过[归档入口](../src/kernel/adapters/storage/api/archive.ts)复用同一布局。跨盘移动保持临时文件校验、替换、删除源文件的顺序。
- [AtomicFileWriter](../src/kernel/util/concurrency/atomicFileWriter.ts) 通过构造器接收文件操作、平台及等待策略。默认实例只读，状态属于单次写入。[插件替换](../tests/coverage/adapters/pluginBundle.test.ts)和[补丁恢复](../tests/unit/coverageGapClosure2.test.ts)的失败测试分别使用独立实例。
- 2026-12-26 第三批将 [ProcessTreeKiller](../src/kernel/adapters/tool/shell/processTreeKiller.ts) 改成实例，构造时接收平台、信号和命令执行器。默认实例只持有冻结的操作集合。Windows 按句柄异步终止、按 PID 同步终止，POSIX 先终止进程组，失败再尝试单进程。[平台回退测试](../tests/coverage/wave5/tools/shellInvocationAndTreeKiller.coverage.test.ts)使用替身，避免对真实 PID 发信号。
- 2026-12-28，[例外清单](../defaults/impure-static-allowlist.json)中的整类 I/O、混合类静态 I/O 成员、可变静态字段均为 0。对应检查仍在 `npm run verify` 中执行。
- 2026-12-25 将最后 7 个混合类 / 8 个静态 I/O 成员迁出：`PathSuggestion` 整类实例化（缓存/时钟/目录读取注入）；`PathBinaryResolver.forEnvironment`、`StagingWorkspace.create`、`WorkflowIsolation.create`、`WorkflowWriteSnapshot.capture`、`EffectJournal.open` 与合作 `LongTaskSandbox.materialize`/`initGit` 迁为实例方法或实例服务；`WorkflowIsolation.create` 改为 `WorkflowIsolationCreator.create` 实例方法；其余 5 个公开静态入口保留同签名薄委托（`PathBinaryResolver.forEnvironment` → `BinaryPathEnvironment`，`StagingWorkspace.create` → `StagingWorkspaceProvisioner`，`WorkflowWriteSnapshot.capture` → `WorkflowWriteSnapshotCapturer`，`EffectJournal.open` → `EffectJournal.load`，`LongTaskSandbox.materialize` → `LongTaskSandbox.build`），逻辑全在显式实例。重放解析仍只在 `EffectJournal` 保有唯一校验口径。复核时按 `file` 确定责任模块，按 `members` 数组长度统计；`ioMembers` 现为空。容器沙箱已复用 [SandboxCommandProbe](../src/kernel/adapters/sandbox/sandboxCommandProbe.ts)，移除 `commandOnPath`，保留服务可用性检查 `probeServer`。

## 2.3 迁移结果

- 配置入口每次读取一份环境，校验器只解析传入值。子进程环境按启动时加载的键表筛选。[工作区信任](../src/kernel/config/workspaceTrustResolver.ts)由实例读取配置和授权记录，指纹、别名、授权失败及策略下限沿用原有判据。
- 启动装配、Chrome、PTY、沙箱命令、原生启动器与 SDK 探测改用可注入实例。Windows 命令定位缓存跟随 CLI worker。快照读写保留读取上限和原子替换；文件工具的读取上限由工具实例的 `FileReadLimit` 检查，LSP 进程适配器同样持有实例。
- `WorkerEntryUrl` 按调用模块产物扩展名推导入口，不再探测文件系统。`SafePort` 由注入的分配器获取端口，组合根提供临时监听探测 `SafePortProbe`，测试可注入失败分配器。两项及 `FileReadLimit` 已从静态例外移出。
- 长任务评测、变异检查、会话和临时文件清理改用实例。候选程序执行前被沙箱拒绝或裁决抛错时也清理临时文件。对外保留 `WorkspaceTrust.resolve`、`MutationGate.check`、`VerifiableReward`、`SessionGc.run`、`TmpSweep.run` 和 `McpAuthFlow.run`，由各模块维护这些现有入口。公开调用方迁完后才可删除委托。
- [出站策略](../src/kernel/security/egressPolicy.ts)逐个检查解析地址，[绑定地址的传输](../src/kernel/security/pinnedFetch.ts)管理每次请求的连接代理。授权回调、超时与令牌写入由授权实例管理。风险权重经内建默认值加载器读取，审批和回执复核共用冻结的权重快照。
- [工作树操作](../src/kernel/subagent/worktreeOps.ts)复用键控读写锁。同一进程的编排器共享仓库互斥，最后一个操作退出即移除键。目录复制失败也会清理已分配的目录。[实例隔离测试](../tests/unit/runtimeServiceIsolation.test.ts)覆盖不同来源、并行出站判定、复制失败和锁释放。

### 最后四个入口的迁移

| 入口 | 实例职责 | 验证 |
| --- | --- | --- |
| `BuiltinWasmWorker` | 线程入口提供引擎、端口与载荷。编译后仍先拒绝导入，再实例化并检查内存。 | [真实模块、缺失引擎及并发实例化失败](../tests/coverage/wave3/entries/builtinWasmWorker.test.ts) |
| `IsolationVmWorker` | 每次执行只回传一次结果，取消延迟回传并移除自己注册的两项异常监听。 | [拒绝、异常、再入与监听隔离](../tests/coverage/wave3/tools/isolationVmWorker.coverage.test.ts) |
| `CodeSandboxWorker` | 每个沙箱管理独立的端口与待回复请求。成功和失败都解除消息监听。 | [并发同序号请求和失败清理](../tests/coverage/wave3/entries/codeSandboxWorker.test.ts) |
| `ServeInstance` | 维护模块以 [ServeInstanceRegistry](../src/kernel/maintenance/serveInstanceRegistry.ts) 管理登记，复用原子写入器，退役前核对 PID。 | [进程接管、写入失败及清扫](../tests/unit/serveInstance.test.ts) |

`@attestkern/kernel/maintenance` 保留已发布的 `ServeInstance` 方法签名，由维护模块负责。内部巡检直接调用实例。只有公开入口按兼容流程退役后才可删除委托。

## 2.4 共享状态

| 原字段 | 归属和验证 |
| --- | --- |
| `MacOsSeatbeltSandbox.exitHookArmed`、`WindowsNativeSandbox.cleanupRegistered` | 两个后端在各自实例中跟踪临时文件。[SandboxExitCleanup](../src/kernel/adapters/sandbox/sandboxExitCleanup.ts) 在第一个实例登记时绑定退出监听，最后一个实例释放时注销。[退出测试](../tests/coverage/final2/adapters/attestkern-200b-sandbox.test.ts)覆盖重设范围、正常释放和进程退出。 |
| `ShellProcessRunner.consoleInheritRequired` | 同一后台任务注册表下的前后台命令复用控制台策略。独立注册表和独立执行器互不影响。[后台用例](../tests/coverage/wave2/plugin-media/backgroundJobRegistry.test.ts)核对传给子进程的选项。 |
| `HashChain.emptyKeyWarned` | [Logger.warnOnce](../src/kernel/util/logger.ts) 按日志实例和事件对象去重。空密钥告警内容和哈希输入不变。已有 Logger 增加实例方法，包入口未新增导出名。 |
| `Crc32.table` | 按固定多项式预计算并冻结查找表。[标准向量](../tests/unit/mediaDomain.test.ts)覆盖完整输入、指定区间和空输入。 |
| `BootstrapTexts.data` | 装配时通过注入的读取器解析启动文案，冻结字符串表。加载错误仍独立报错，避免递归调用文案目录。 |
| `ToolTexts.data`、`ToolTexts.params`、`ToolResultTexts.data` | 同一 [TextCatalog](../src/kernel/util/textCatalog.ts) 按名称和形状复用已校验的表。描述、参数和结果各自检查缺键。 |
| `ToolExposureLexicon.data` | 装配时校验分类、关键词、工具名和理由模板，向规划器传入只读快照。[隔离测试](../tests/unit/toolExposureLexicon.test.ts)验证改写来源不会影响已有规划器。 |

清单中可变字段归零只覆盖上述扫描口径。以 `readonly` 声明的可变集合仍按下方补查范围单独复核。

## 2.5 审计与回执

| 入口 | 依赖与拒绝语义 | 验收 |
| --- | --- | --- |
| `AuditPacks.verify`、`verifyFile` | 同一 `AuditPackVerifier` 使用注入的文件读取器和时间戳验证器。签发方公钥、摘要预期及 TSA 信任输入随本次调用传递。分开报告链结构与锚定合规结论，读失败保留机读问题码。 | [读取失败与隔离](../tests/unit/auditPackVerifier.test.ts)、[内存及文件锚定](../tests/unit/rfc3161Audit.test.ts) |
| `AuditBundles`、`AttestAuditBundleWriter` | 会话链与全局链使用同一回执验证器。显式导出时间优先，预签证据沿用原有时间提取规则。签名后才落盘，裸包、分片、信任文件和摘要共用 [AuditArtifacts](../src/kernel/bootstrap/auditArtifacts.ts) 的时钟、目录及私有写入规则。 | [签名与摘要对照](../tests/contract/auditBundle.test.ts)、[分片与交付](../tests/contract/auditDelivery.test.ts) |
| `Rfc3161Verifier` | 调用方指定的时间优先于实例时钟。缺信任根、时间无效、过期、签名不符均不能得到已验证结论。原始载荷、JCS 与签名算法保持不变。 | [时间与验签](../tests/unit/rfc3161Verifier.test.ts)、[证书链](../tests/unit/rfc3161Chain.test.ts) |
| `ReceiptAssembler`、`ReceiptStore` | 先修复再检查历史，校验失败不返回句柄。保留独占创建、权限和并发创建后重读。导出先等待记录器落账，按包、信任文件、签名摘要的顺序写入，失败立即中止。 | [文件和密钥](../tests/coverage/wave5/receipts-config/receiptStore.coverage.test.ts)、[导出失败](../tests/coverage/final/core/receiptAssembler.final.test.ts)、[历史链拒绝](../tests/coverage/wave8/core/receiptsEvidence.coverage.test.ts) |

公开的同步复核入口仍返回原结论类型。`/receipts` 的 `AuditBundles`、`Rfc3161Verifier` 增加可构造的实例入口，`AuditPackVerifier` 的第二个构造参数可选。静态入口委托默认实例。包导出名称不变。

## 2.6 实例隔离与释放

| 状态归属 | 行为与验收 |
| --- | --- |
| [指令加载器](../tests/unit/config/projectInstructionsLoader.test.ts) | 按解析后的目录、用户目录与选项组成缓存键，读取和缓存用同一份路径。关闭清空缓存，已开始的读取只能返回给原调用者。保留关闭后可重读的既有约定和[路径保护](../tests/unit/projectInstructionsContainment.test.ts)。 |
| [模型请求指纹](../tests/unit/modelRequestFingerprint.test.ts) | 现有会话实例各自持有最多四个前缀。共享首消息、后续追加和原位修改均对照完整序列化结果。 |
| [索引池](../tests/unit/repoMapEnginePool.test.ts) | 只计本池引擎的引用。最后一次释放清理对应根，重复释放无效。关闭会清空并释放引擎，之后拒绝取用和登记。[图信号缓存](../tests/unit/codeReferenceGraph.test.ts)归各引擎的排序器持有。 |
| [通用重试](../tests/unit/retryInput.test.ts)与[模型重试](../tests/coverage/wave3/models/modelWrappers.coverage.test.ts) | 分别注入延迟和随机源。模型等待取消时清理默认定时器和监听，保留自定义延迟函数及 Retry-After 语义。 |
| [会话回卷](../tests/coverage/wave6/core/agentSessionRuntime.coverage.test.ts) | 同一工厂按存储对象共享登记表。失效回调不能注销替换后的回调，重复注销无副作用。故障仅注入当前存储对应的实例。 |
| [公平调度](../tests/coverage/wave5/core-util/fairSessionScheduler.coverage.test.ts)与[文件协调](../tests/coverage/wave5/tools/workspaceFileCoordinator.coverage.test.ts) | 保留同一工作区跨运行实例的调度、锁和账本。首个配置在同一池内生效，独立池互不覆盖。主动释放与容量淘汰都跳过在途任务。 |

## 2.7 静态成员的保留理由

| 保留项 | 判断依据 |
| --- | --- |
| [Jcs.serialize](../src/foundation/jcs.ts) | 回执签名所需的规范字节由输入决定，保留深度限制和拒绝条件。 |
| [Canonical.canonicalize、stableStringify](../src/foundation/canonical.ts) | 确定性地规范化模型请求，不保存会话指纹。 |
| [Shape](../src/foundation/shape/shape.ts) | 组合结构守卫，返回值只取决于输入和显式传入的判定器。 |
| [Crc32.of、table](../src/kernel/media/crc32.ts) | 算法使用冻结的固定多项式表，计算无共享写入。 |
| [HashChain](../src/kernel/receipts/hashChain.ts) 的摘要运算和告警定义 | 摘要按输入计算，告警内容是冻结值，去重由日志实例持有。 |
| [Rfc3161Verifier](../src/kernel/receipts/anchors/rfc3161Verifier.ts) 的日期、摘要和 nonce 解析 | 输入是已解析材料及显式时间。实例负责选择复核时间与组织校验。 |
| [AuditBundles](../src/kernel/receipts/auditBundle/auditBundles.ts) 的形状守卫、链尾绑定、摘要 | 结构、链尾和规范摘要仅依赖材料。信任根及验证器由调用或实例提供。 |
| [ReceiptAssembler.resolveOptions](../src/kernel/bootstrap/attestKernelReceipts/receiptAssembler.ts) | 布尔开关转选项只依赖参数。文件读取与签发交给实例。 |
| [McpSessionToolObserver.create](../src/kernel/composition/mcpSessionToolObserver.ts) | 显式装配记录器和审计依赖，工厂本身不注册观察者、不触发写入。 |
| [WorkspaceFileCoordinator.createPool](../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts) | 创建独立的协调池并传入实例构造器，文件操作发生在实际使用时。 |

公开兼容入口与纯计算分开判断。`AuditPacks`、`AuditBundles`、`Rfc3161Verifier` 和 `Retry` 保留原有调用方式。现有平台适配器的保留条件见上方 4 项和[精确清单](../defaults/impure-static-allowlist.json)。

## 补查范围与限制

阶段 2.1 按 `tsconfig.json` 创建 TypeScript 程序，检查 3,074 个非声明源文件。沿静态成员引用的导入符号和可解析的调用签名查找文件、网络、进程和线程依赖，另查时间、随机源、模块变量及集合写入。下列结果用于安排复核，**没有加入允许清单**。接口动态分派、回调、反射和别名传递可能遗漏，也不能据此断言某条路径在运行时必然执行。

### 同时有静态和实例成员的类

阶段 2.1 初查的 37 个混合类按职责列在下表。2.7 使用 TypeScript 符号解析核对运行时导入，历史 7 个类的 8 个静态成员（`ioMembers`）现已全部迁尽或降为薄委托，清单 `ioMembers` 为空；静态只读字段和纯计算不在该清单范围。匹配文件、类和成员名，类内新增成员不能沿用相邻成员的登记。方法、箭头属性、访问器和静态初始化块均检查。导入函数作为默认依赖传递也要复核，类型节点、同名局部参数和 `node:net` 的三个纯 IP 解析器排除。检查限于直接导入绑定和字面量动态导入，无法证明间接调用没有 I/O。

| 范围 | 复核位置 | 后续判断 |
| --- | --- | --- |
| 插件与评测 | `PluginBundler`、`PluginProfileStore`、`PluginRegistry`、`WorkerCapabilityBroker`、`LongTaskSandbox` | 2.2、2.3 核对安装写入、目录复制、限量读取和评测隔离 |
| 配置与信任 | `ConfigFile`、`WorkspaceTrustStore`、`BuiltinDefaults`、`DangerousCommands`、`DelegationTrustRegistry`、`ServerAuthGuard` | 2.3 分开文件探测、规则加载、地址判断和令牌生成 |
| 存储与审计 | `AesGcmTextCodec`、`AuthorizationLedger`、`DiskCachedEmbeddingAdapter`、`DurableJsonlAppender`、`EffectJournal`、`FileLock`、`FileLongTermMemory`、`GraphStore`、`PathLock` | 2.3、2.5 保留文件限额、排他性、追加及恢复顺序 |
| 工具与工作区 | `GitWorkspaceSnapshot`、`GlobTool`、`GrepTool`、`PatchedFileJournal`、`PathSuggestion`、`StagingWorkspace`、`WorkflowIsolation`、`WorkflowWriteSnapshot` | 2.3 核对工作区约束、快照、暂存和回收 |
| 系统与媒体 | `ChromeProcess`、`ContainerSandbox`、`GifFrameExtractor`、`LinuxLandlockSandbox`、`MacOsSeatbeltSandbox`、`PathBinaryResolver`、`ShellInteractiveExecutor`、`ViewMediaTool`、`WindowsNativeSandbox` | 2.3、2.4 区分平台探测、子进程操作和退出清理 |

### 间接读写、时间与随机源

| 已核对的调用路径 | 处理决定 |
| --- | --- |
| [PrivateSkillSource](../src/kernel/plugin/privateSkillSource.ts) 与 [BundleCodec](../src/kernel/plugin/bundleCodec.ts) → [BundleReader](../src/kernel/plugin/bundleReader.ts) → [BundleDecoder](../src/kernel/plugin/bundleDecoder.ts) | 2.2 已分离读取与解码。私有源先检查文件大小，读包失败仍然拒绝安装。旧 `/runtime` 已删除；保留的同步方法行为由[插件运行时内部契约](../tests/integration/pluginRuntimeInternals.test.ts)核对 |
| [InstalledPluginLoader](../src/kernel/plugin/installedPluginLoader.ts) → [PluginFiles](../src/kernel/plugin/pluginFiles.ts) 和 [PluginHost](../src/kernel/plugin/pluginHost.ts) | 2.2 已把目录探测移出启动装配。每次装载只读取一次清单原文，工作区信任仍核对原文摘要。内核装配时确定远程开关，旧 `PluginLoader` 独立调用时按调用环境决定 |
| [RegistryTransportFactory](../src/kernel/plugin/registryTransportFactory.ts) → [RegistryTransport](../src/kernel/plugin/registryTransport.ts) | 1.8 已移除模块初始化时的环境读取。每个注册表在创建时解析一次响应上限，索引与安装复用。独立远程源以构造为界，旧静态方法以本次请求为界。 |
| [ToolExposureLexicon](../src/kernel/context/toolExposureLexicon/toolExposureLexicon.ts) 和 [ToolResultTexts](../src/kernel/adapters/tool/toolResultTexts.ts) → [TextCatalog.load](../src/kernel/util/textCatalog.ts) → [builtinDefaults.json](../src/kernel/util/builtinDefaults.ts) | 2.4 已移除工具文案的重复缓存，词典在规划前完成加载 |
| [ConfigValidation.readEnvConfig](../src/kernel/config/configError/configValidation.ts) 接收 [ConfigError](../src/kernel/config/configError.ts) 提供的环境， [ProjectInstructions](../src/kernel/context/projectInstructions.ts) → `WorkspaceGuard.resolveSafe` | 2.3 已将读取移至配置入口，2.6 已复核路径保护和加载器隔离 |
| [AuditPacks.verifyFile](../src/kernel/receipts/auditPack/auditPacks.ts) → [AuditPackVerifier](../src/kernel/receipts/auditPack/auditPackVerifier.ts) → `ArtifactReader` | 已验证读取失败、逐次传递信任根与同步返回 |
| [AuditBundles.build](../src/kernel/receipts/auditBundle/auditBundles.ts) 和 [Rfc3161Verifier.verify](../src/kernel/receipts/anchors/rfc3161Verifier.ts) 在缺省时取当前时间 | 2.5 已区分传入时间和实例时钟，保留纯日期解析 |
| [Retry](../src/kernel/util/concurrency/retry.ts) 调用 `setTimeout`、`Math.random`，[Id](../src/kernel/util/id.ts) 读取时钟并递增模块计数器，[ToolCallIdAllocator](../src/kernel/adapters/model/toolCallIdAllocator.ts) 在静态初始化和构造时取随机字节 | 延迟和抖动可按实例注入。[工具调用标识](../tests/unit/toolCallIdAllocator.test.ts)保留进程域、实例域和递增序号；`Id` 的模块计数器仍是进程状态，不列为纯算法。 |

### 隐藏状态

`readonly` 限制字段重新赋值，仍可修改集合内容。还要检查实例方法对类字段的写入、传给其他方法的集合和模块级变量。以下是优先复核项。

| 状态 | 处理决定 |
| --- | --- |
| [Dpapi](../src/kernel/config/dpapi.ts) 的两张转换缓存、[McpAuthProvider](../src/protocols/mcp/mcpAuthProvider.ts) 的令牌缓存 | DPAPI 缓存只在单次配置读写内复用。MCP 缓存按连接器隔离，区分服务、用户目录和凭据摘要，保留提前 30 秒失效及容量上限 |
| [Runtime](../src/kernel/composition/runtime.ts) 的 `fetchGuards` 与 `egressProxies`、[WorktreeOps](../src/kernel/subagent/worktreeOps.ts) 的仓库锁 | [进程 fetch 守卫](../tests/unit/networkEgressGuardInstall.test.ts)只允许一个配置安装，拒绝第二个并在释放时恢复。[代理](../tests/unit/compositionDisposeRepoMap.test.ts)按配置停止、移除并等待未完成写入，写入失败向调用方报告。工作树锁由实例持有，操作结束后释放。 |
| 沙箱的 `live`、`pendingScripts`，以及 [ShellProcessRunner](../src/kernel/adapters/tool/shell/shellProcessRunner.ts) 的控制台策略 | 2.4 已移除两个静态集合及三个可写标志，验证退出只清理一次和控制台策略隔离 |
| [FairSessionScheduler](../src/kernel/util/concurrency/fairSessionScheduler.ts)、[WorkspaceFileCoordinator](../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts)、[CodeReferenceGraph](../src/kernel/context/codeReferenceGraph.ts) 共享表 | 2.6 已核对独立池、最后引用和在途任务，图信号随引擎失效 |
| [CompactionStateCodec](../src/kernel/context/compaction/compactionStateCodec.ts)、[RepoMapPayload](../src/kernel/context/repoMap/repoMapPayload.ts)、[ToolExposurePlanner](../src/kernel/core/toolExposurePlanner.ts) 的对象缓存 | [压缩指纹](../tests/unit/compactionInvariant.test.ts)的两个弱引用表归单个压缩器所有，另一个压缩器会重新核对同一对象的内容。[同一实例内的指纹和工具结构](../tests/unit/perfShortCircuits.test.ts)按对象身份复用，替换引用触发重算。[语料视图](../tests/unit/repoMapPayload.test.ts)以语料对象为键。调用方须替换已变化的嵌套数组或语料，不能指望弱引用发现原位修改。[分词强引用缓存](../tests/unit/toolExposurePlanner.test.ts)仍受 512 条和单条 16,384 字符限制。 |
| [CronExpression](../src/kernel/automation/cronExpression.ts) | 共用已解析的表达式和时区格式器，只含表达式、时区信息，分别按插入顺序保留 512、64 项。[调度测试](../tests/unit/routineScheduler.test.ts)插入 513 项后确认旧对象被替换，遍历 65 个时区再回到 UTC 复查匹配。时区验证只观察结果。 |
| [PathSuggestion](../src/kernel/adapters/tool/fs/pathSuggestion.ts) | 按工作区根分隔，只为路径提示缓存文件名，最多 8 个根，30 秒后重扫。期间同根新增文件可能暂时不出现在建议中。[测试](../tests/unit/pathSuggestion.test.ts)验证不同根、时间到期与第九个根触发逐出。 |
| [Id](../src/kernel/util/id.ts) | 同一进程中的事件工厂共享递增序号，避免同时创建时各自从零开始。[固定时间交错生成](../tests/unit/eventFactoryIds.test.ts)的 200 个标识无重复。此项不承诺跨进程唯一。 |
| [PluginWorkerCounters](../src/kernel/plugin/worker/pluginWorkerCounters.ts) | [加载器](../src/kernel/plugin/installedPluginLoader.ts)持有本地计数，同一宿主的监督器重启后保留累计。不同加载器不会读到彼此的数值。可选汇总端只接收事件。 |

**插件指标复核**　改动前同一进程内两次导入旧入口，同名插件读数依次为 0、1、2。现在 [计数测试](../tests/coverage/wave2/plugin-media/pluginWorkerMetrics.test.ts)覆盖快照与汇总，[加载器测试](../tests/unit/pluginLoader.test.ts)验证同名插件在两个宿主各计一次、汇总增加两次。[监督器测试](../tests/coverage/wave2/plugin-media/pluginWorkerSupervisor.test.ts)通过模拟子进程验证并行隔离与崩溃重启。

[旧诊断入口](../src/kernel/plugin/worker/pluginWorkerMetrics.ts)仍保留按插件名汇总的进程计数，随 5.5 评估退役。清空旧汇总不改变宿主计数，测试无需重置进程状态。
