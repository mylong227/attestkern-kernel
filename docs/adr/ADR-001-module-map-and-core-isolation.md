# ADR-001: 能力模块清单、依赖矩阵与 runtime-core 端口隔离

- 状态：Accepted（2026-12-19）
- 决策者：架构负责人
- 关联：ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md §2.2、§3 P0-1、§9.2、§9.5/9.6
- 取代：无（首个模块边界 ADR）

## Context

决策时，`arch:check` 在文件级报 0 环、0 跨层违规，但把运行时依赖聚合到 `kernel/<领域>` 后有 27 个子系统落在同一强连通分量，`kernel/core` 直接 import config、context、security、receipts、skill、governance 等具体实现。文档宣称“core 只认端口”，实际主循环把安全台账、校准器、审批策略、回执记录器、技能注册表等具体类型 new 进字段。`StepRunnerDeps` 57 个字段是这一模式的结果。

粗层四层（contracts/kernel/protocols/host）的划分不足以表达子域边界：只要不跨层，任何 kernel 模块都能互相 import。需要在“目录暂不搬迁”的前提下，先定义可执行的逻辑模块边界与允许依赖方向。

## Decision

<!-- module-list -->
1. 以下逻辑模块标识责任边界，实际源码和包入口见[模块手册](../modules/README.md)。模块清单包括 `foundation`、`runtime-core`、`model-access`、`tools`、`context-memory`、`policy-safety`、`audit-receipts`、`persistence`、`extensions-autonomy`、`protocols-host`、`evaluation-ops`。
2. 允许依赖方向：
   - `foundation` 只依赖自己；无业务、无 I/O、无进程环境。
   - `runtime-core` 只依赖 `foundation` 与**自己声明的端口**（端口归消费方公开面，当前 `contracts/ports/**` 已声明端口沿用）。禁止 import 具体 config/adapter/security/receipts/context/policy/skill/governance 实现、协议实现，禁止运行时读 env；`import type` 也不得指向具体实现模块。
   - 能力模块只依赖自身实现、`foundation`、其他模块**公开 api/端口**；禁止相对路径/绝对内部路径穿透。
   - `protocols-host` 只依赖公开 `HostFacade`/`AgentPort`，不 import kernel 内部；`protocolsSupport` 支撑面已删除，不得重建。
   - 跨模块依赖图必须无环。
3. 当前目录到逻辑模块的**临时归属**（过渡清单，不是已搬迁）：
   - `src/kernel/core/**` → runtime-core
   - `src/contracts/**` → 跨模块纯契约/端口
   - `config/**`、`composition/**`、`bootstrap/**` → 启动/组合层，环境与共享 schema 的独立归属见[阶段 6.3](#阶段-63-的依赖方向)
   - `adapters/model/**` → model-access；`adapters/tool/**` → tools
   - `context|retrieval|search/**` → context-memory
   - `security/**` 及 approval/sandbox/policy 适配器 → policy-safety
   - `receipts|governance/**` → audit-receipts
   - `adapters/storage/**` → persistence
   - `protocols|workbench/**`、`adapters/mcp/**` → protocols-host
   - `plugin|skill|autonomy|evolution|capability/**` → extensions-autonomy
   - `eval|observability|maintenance/**` → evaluation-ops
   - 其余目录暂未归属。
4. 现有跨边界违规是**迁移债务清单**，不是永久许可；只减不增。阶段 1–2 的局部改造不得新增 core→具体实现的依赖。
5. 不在本阶段拆微服务、不引入服务总线或 DI 框架。理由：本系统的复杂度集中在安全/回执/并发/取消/事件顺序，进程内调用便于保持裁决同步性与回执顺序；模块化收益来自可执行边界，不来自网络边界。拆分布式服务会引入延迟、一致性与运维成本而不解决当前问题。

## 阶段 3.1 的装配范围

[运行时清单](../../src/kernel/composition/moduleManifest.ts)登记 11 项实际贡献。纯契约层 `foundation` 无需安装，预算沿用已有的 `cost-control` 配置归属。主实例安装全部贡献，子代理跳过可选的 `evaluation-ops`，避免重复计量。模块导入边界仍由后续依赖矩阵核验。

[组合器](../../src/kernel/composition/moduleComposer.ts)按依赖顺序安装，同层遵循声明顺序。可选模块在场时参与排序和环检测。安装器只读已声明的令牌，运行时按具名字段接收结果。外部插件容器仍只登记模型、工具、存储、事件、沙箱和审批六个基础端口。

[主运行时](../../src/kernel/composition/runtime.ts)按取得顺序登记清理操作，启动失败和正常关闭时逆序释放。某项释放失败也继续清理其他资源，启动错误优先返回。子代理只关闭自己创建的存储。

## 阶段 3.2 的模块检查

[模块矩阵](../../scripts/lib/moduleDependencyMatrix.ts)按本 ADR 的过渡归属检查全部源码。为覆盖原先未归属的路径，扫描时将传输、RPC 和协议支撑归协议宿主，子代理、资源包、自动化和工作进程归扩展自治，监督内核归策略安全，其余适配器按具体目录登记。新增未登记的目录会触发错误。这些归属用于检查，不改变包入口和目录位置。

[依赖扫描](../../scripts/lib/sourceDependencies.ts)读取静态清单中的必需与可选依赖，核对包导出对应的公开文件。跨能力模块的调用需要已声明的依赖和具名公开入口，直接指向实现文件的类型引用也受检。通用入口及启动装配可以组装具体实现。核心只使用自身、契约、基础层及已记录的旧工具层引用。原先从自治模块转发的完成判定改为直接使用 `foundation/WorkflowCompletion` 的同一算法。

[存量明细](../../scripts/module-dependencies.baseline.txt)由引用方负责消减。每条内部引用迁至公开入口或契约后即移除，核心对 `kernel/util` 的已有引用、基础层对契约类型的已有引用也按文件逐条收紧。运行时图与合并类型的图分别登记处在强连通分量内的有向模块边。拆环后对应记录随 `npm run arch:update` 撤销，已修复的旧许可不能留在表中。检查同时展示排除组合层及工具层后的能力模块子图。实际计数见[架构快照](../ARCHITECTURE.md#模块依赖矩阵)，反例见[门禁测试](../../tests/unit/moduleDependencyMatrix.test.ts)。

## 阶段 6.3 的依赖方向

[环境入口](../../src/kernel/config/kernelEnv.ts)和[子进程环境](../../src/kernel/config/childProcessEnvironment.ts)仍按规则 8 使用唯一环境读取点。扫描时两者组成 `environment`，将[共享配置定义](../../src/kernel/config/schema)计入 `config-schema`。原先将这两组文件与创建完整运行时的组合根合并，会把读取基础配置也算作调用组合根。两组文件仍计入全部图，现额外拒绝它们对装配层和能力模块的任何反向引用，包括类型引用。配置启动代码使用环境入口、配置切片与出站字段定义。其余历史调用继续按文件核对。

工作流和子代理从[子代执行端口](../../src/contracts/ports/subagent/subagentExecutionPorts.ts)取得工厂，只有[组合层](../../src/kernel/composition/subagentRuntimeFactory.ts)接触子代安装清单。工作台的独立宿主向完整宿主提供共用资源，依赖方向不再返回完整宿主。文件图与模块图均检查运行时边、合并类型后的边，文件自引用也会阻止更新快照。当前依赖见[模块依赖矩阵](../ARCHITECTURE.md#模块依赖矩阵)。

## 仓内模块入口

包的 `exports` 决定外部宿主可见的路径。[安装清单](../../src/kernel/composition/moduleManifest.ts)的 `requires` 和 `optionalRequires` 决定启动顺序。例如运行时安装需要工具和审计能力，而能力实现可以使用运行时提供的端口。把源码依赖强行写成安装依赖会改变启动顺序。

仓内使用[入口清单](../../scripts/lib/moduleInterfaces.ts)声明确切的文件及消费模块。各能力维护者负责自己的 `api`、`install` 和具名导出。新增入口需有实际消费方。最后一个消费方迁走时同步删除对应声明和无用入口。登记目录名、使用类型引用或声明安装依赖均不能开放实现路径。

- [扫描器](../../scripts/lib/sourceDependencies.ts)验证入口只从已解析的本地文件具名转发。[依赖矩阵](../../scripts/lib/moduleDependencyMatrix.ts)要求转发目标属于同一模块。原有核心、工作台、环境和共享配置边界仍独立检查。文件图和模块图使用完整的运行时及类型边。
- LSP 进程、GIF 帧编解码和插件装载器使用独立的按需装配入口。同一调用文件只要还存在一条静态运行时引用，检查就会拒绝。[门禁反例](../../tests/unit/moduleDependencyMatrix.test.ts)同时覆盖未登记调用、缺失目标、通配转发与跨模块转发。
- 适配器只获得读取当前上下文、读取登记键和投影子进程环境的操作。建立与切换快照仍由启动层掌握。现有适配器读取环境的责任仍需逐项迁至启动配置或显式注入。
- 维护者按需要合并加载的实现划分入口，避免经主入口加载仅供评测、治理和审计子路径使用的能力。入口本身会增加模块加载次数，后续性能复核需包含冷启动。

## Consequences

- 正面：给出可执行的边界判据，让阶段 3–4 的 core 隔离有明确终点；扩展演练（provider/tool/protocol）可用“是否修改 core/中央注册”验收。
- 代价：迁移期需为未切模块保留旧装配与对照测试；目录归属是临时的，后续搬目录须 `git mv` 保持历史、且一模块一 PR。
- 阶段 6.3 已清除文件和模块的全部循环依赖。`arch:check` 会拒绝运行时或计入类型后的新增依赖环，`arch:update` 也不能将它们写入基线。
