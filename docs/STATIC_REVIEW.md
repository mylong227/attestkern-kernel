# 静态服务复核

以 `df3a7f7e` 为基线。阶段 2.1 完成了盘点，运行时代码保持原样。[例外清单](../defaults/impure-static-allowlist.json)逐项列出文件、类、字段、责任方、保留原因及移除条件。`removeWhen` 开头的编号对应[后续任务](OPTIMIZATION_BACKLOG.md)。迁移时先固定对外行为，完成相应条件后删除该条。

## 机检覆盖的范围

| 接续任务 | I/O 候选类 | 可变字段 | 处理决定 |
| --- | ---: | ---: | --- |
| 2.2 插件 | 4 | 0 | 分离读包、加载和目录探测，保留字节解码及清单解析 |
| 2.3 平台、启动与运行服务 | 44 | 0 | 保留平台差异和装配入口，逐项把探测、读写、计时和清理交给有明确生命周期的实例 |
| 2.4 共享状态 | 1 | 10 | 启动文案同时涉及读文件和缓存，两个条件分别核销 |
| 2.5 审计与回执 | 3 | 0 | 分离归档写入、时钟及密钥存储，保持签发顺序和同步拒绝 |
| 合计 | 52 | 10 | 以类或字段为单位，两列有重叠 |

`npm run impure:static:check` 扫描 `src` 下的非声明 TS 文件。现有口径把只有静态方法或静态函数属性且没有实例属性的具名类，与**同一文件**的指定 Node I/O 导入或转发关联。另查所有具名类未标 `readonly` 的静态属性，排除箭头函数和函数表达式。通过仅表示候选已登记。

- 原清单的 7 个目录和 15 个文件均已改为精确匹配。版本 2 要求文件、类名一致，字段还要匹配字段名。旧目录规则、空理由、空责任方、空移除条件均拒绝。类改名后原条目过时，新名称单独检查。[契约测试](../tests/contract/impureStaticCheck.test.ts)覆盖这些边界。
- [IsolationVmWorker](../src/kernel/adapters/isolation/isolationVmWorker.ts) 与 [CodeSandboxWorker](../src/kernel/adapters/tool/code/codeSandboxWorker.ts) 在模块入口接收线程端口。[ToolRiskScorer](../src/kernel/security/toolRiskScorer.ts) 在模块初始化时读权重。三者都命中同文件规则，后续应拆入口接线或加载过程，保留可独立测试的规则。
- [KernelEnv](../src/kernel/config/kernelEnv.ts) 读取子进程环境键表。[EmbeddingStackAssembly](../src/kernel/config/embeddingStackAssembly.ts) 创建缓存目录。[WindowsShim](../src/kernel/worker/windowsShim.ts) 查找可执行文件、解析垫片并缓存查找结果。清单已按实际调用修正旧描述。

## 补查范围与限制

本次按 `tsconfig.json` 创建 TypeScript 程序，检查 3,074 个非声明源文件。沿静态成员引用的导入符号和可解析的调用签名查找文件、网络、进程和线程依赖，另查时间、随机源、模块变量及集合写入。下列结果用于安排复核，**没有加入允许清单**。接口动态分派、回调、反射和别名传递可能遗漏，也不能据此断言某条路径在运行时必然执行。

### 同时有静态和实例成员的类

在静态成员中引用 Node I/O 模块绑定的混合类共 37 个。下表按职责分组。2.7 建立成员级检查时要区分传入函数、实际调用与纯判断。例如 `ServerAuthGuard.bracketedHost` 使用 `isIP` 解析地址，不会发起连接。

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
| [PrivateSkillSource.readManifest](../src/kernel/plugin/privateSkillSource.ts) → [BundleCodec.readManifestJson → readFiles](../src/kernel/plugin/bundleCodec.ts) → `readFileSync` | 2.2 先固定 [`/runtime` 导出](../src/runtimePublic.ts)的读包和失败契约。保留缺文件、损坏包、无清单的拒绝行为 |
| [PluginLoader](../src/kernel/plugin/pluginLoader.ts) → [RegistrySourcesShared](../src/kernel/plugin/registrySourcesShared.ts) | 2.2 拆开目录读取、清单解析与动态导入，保留工作区信任判定 |
| [ToolExposureLexicon](../src/kernel/core/toolExposureLexicon/toolExposureLexicon.ts) 和 [ToolResultTexts](../src/kernel/util/toolResultTexts.ts) → [TextCatalog.load](../src/kernel/util/textCatalog.ts) → [builtinDefaults.json](../src/kernel/util/builtinDefaults.ts) | 2.4 收回重复缓存，避免核心因首次使用触发文件读取 |
| [ConfigValidation.readEnvConfig](../src/kernel/config/configError/configValidation.ts) → `KernelEnv.current`， [ProjectInstructions](../src/kernel/context/projectInstructions.ts) → `WorkspaceGuard.resolveSafe` | 2.3 检查环境读取时机，2.6 复核路径保护和加载器隔离 |
| [AuditPacks.verifyFile](../src/kernel/receipts/auditPack/auditPacks.ts) → [AuditPackVerifier](../src/kernel/receipts/auditPack/auditPackVerifier.ts) → `ArtifactReader` | 已有实例和可替换读取器。保留公开薄委托，2.5 复核信任根及失败传播 |
| [AuditBundles.build](../src/kernel/receipts/auditBundle/auditBundles.ts) 和 [Rfc3161Verifier.verify](../src/kernel/receipts/anchors/rfc3161Verifier.ts) 在缺省时取当前时间 | 2.5 区分外部传入时间和默认时钟，保留纯日期解析 |
| [Retry](../src/kernel/util/concurrency/retry.ts) 调用 `setTimeout`、`Math.random`，[Id](../src/kernel/util/id.ts) 读取时钟并递增模块计数器，[ToolCallIdAllocator](../src/kernel/adapters/model/toolCallIdAllocator.ts) 在静态初始化和构造时取随机字节 | 2.6 分别核验延迟、抖动、标识唯一性和运行实例隔离 |

### 隐藏状态

`readonly` 限制字段重新赋值，仍可修改集合内容。还要检查实例方法对类字段的写入、传给其他方法的集合和模块级变量。以下是优先复核项。

| 状态 | 处理决定 |
| --- | --- |
| [Dpapi](../src/kernel/util/dpapi.ts) 的两张转换缓存、[McpAuthProvider](../src/protocols/mcp/mcpAuthProvider.ts) 的令牌缓存 | 2.3 核验敏感数据保留时间、身份隔离和失效。容量上限无法证明隔离 |
| [Runtime](../src/kernel/composition/runtime.ts) 的 `fetchGuards` 与 `egressProxies`、[WorktreeOps](../src/kernel/subagent/worktreeOps.ts) 的模块锁表 | 2.3 核验启动失败和关闭时的释放，保留同仓库互斥 |
| 沙箱的 `live`、`pendingScripts`，以及 [ShellProcessRunner](../src/kernel/adapters/tool/shell/shellProcessRunner.ts) 的控制台策略 | 2.4 与对应的三个可写标志一起迁移，验证退出只清理一次，避免一个执行环境的失败改变另一个环境的行为 |
| [FairSessionScheduler](../src/kernel/util/concurrency/fairSessionScheduler.ts)、[WorkspaceFileCoordinator](../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts)、[CodeReferenceGraph](../src/kernel/context/codeReferenceGraph.ts) 共享表 | 2.6 核验不同配置的隔离、最后引用释放及在途任务。保留实测有效的协调和缓存能力 |
| [CompactionStateCodec](../src/kernel/util/compactionStateCodec.ts)、[RepoMapPayload](../src/kernel/context/repoMap/repoMapPayload.ts)、[ToolExposurePlanner](../src/kernel/core/toolExposurePlanner.ts) 的对象缓存 | 2.6 分开评估弱引用与强引用，验证相同输入输出一致、键的可变性和失效规则 |
