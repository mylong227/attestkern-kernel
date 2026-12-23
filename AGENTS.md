# AGENTS.md —— AttestKernel 项目代码标准（对所有在此仓库工作的 AI/代理生效）

> 完整规范：`.agents/skills/coding-style/SKILL.md`（必须加载，`name: coding-style`）；本文件是其同步摘要，修改时两处同步。随包技能 `defaults/skills/harness-core.json` 的 `attestkern-coding-standard` 同步精简规则。
> 用户级 `universal-coding-standard` 的通用原则继续适用；本仓规则（尤其类/文件内聚、静态函数、模块边界、配置、第二份共享分级）以项目规定为准。
> 新代码与本次改动必须达标；既有违规是迁移债务，不能作为新增违规的理由。安全/正确性不变量优先于解耦、复用、精简。
> 文中 `foundation`/`runtime-core`/`ConfigSlice`/`ConfigComposer`/`ModuleContext`/`HostFacade`/`ToolContribution` 等是目标设计词汇，多数尚未在代码中存在，不是可 import 的 API；按后续 ADR/迁移实现，不得伪造空层并把计划当现状。

## 1. 职责、文件与对象

1. 一个类一句职责且不含“和/或”；一个文件表达一个内聚概念，文件以主类 camelCase 命名。**不再强制一文件一主类/一类型一文件**：同一概念的值对象与小类型可同文件；不得为绕体量指标拆碎文件/类。
2. 领域行为住类/值对象；禁止 `function` 关键字（含嵌套）；不导出自由函数。仅本模块使用的无状态纯 helper 可用私有 `const` 箭头函数；不得仅因语法规则把函数套成“命名空间静态类”。只有无状态、无依赖、确定性的纯值/纯计算才允许纯静态类。
3. 成员修饰符全显式（public 不省略）、禁 `any`/`var`、不可变优先、组合优于继承；方法名即契约，单一抽象层次、尽量一屏。常规参数 ≤3；禁止几十字段的 deps/options 参数袋靠条件 spread 兜底。方法内不得偷 new 具体 I/O/适配器（组合根/工厂除外）。
4. 端口只在真实可替换的边界定义，不搞“每类一接口”；内部 DTO 留在模块，只有跨模块/公开稳定类型才进 contracts。

## 2. 静态函数与状态

- **允许**：纯计算/纯值静态类（canonical、哈希、编码、schema、纯数学/文本）；纯装配工厂只在组合根/模块安装器且全部输入显式。
- **必须实例 + 构造注入**：有 I/O（fs/net/子进程/文件/网络）、时钟、随机、环境、缓存、注册表、生命周期或跨步骤编排的静态“工具类”。验证/读取/编排是服务，不是纯函数；密码学纯算法可保留静态。
- **禁止**：静态可写缓存、静态注册表、静态 setter/测试钩子（如 `static defaultReader`/`static realDelay`）、靠 `reset()` 的测试隔离。
- **例外**：经实测有价值的进程级共享基础设施须由组合根创建、注入、明确 owner/失效/引用计数/close，可测试隔离；不是隐藏 `static shared`。
- 状态归属：进程/组合根只读/共享资源 → Runtime（配置快照/实例服务/缓存）→ Session（跨回合状态）→ Turn（预算/完成判定）→ Step（本步投影/usage）。禁止跨层泄漏；模块不得共享可变单例。
- 迁移法：列隐式依赖 → 分纯核心 → 注入 Reader/Clock/Verifier/Store 等实例服务 → 定 owner/生命周期 → fake 与多 Runtime 隔离测试 → 旧 static 仅薄 facade 后删除。不得为了静态清零而实例化纯数学类。
- 内部路径禁止按字符串 key 服务定位器（`Container.get('...')`/内部 registry）；依赖来自类型化构造参数或模块贡献。Container 仅可作为经批准的外部扩展 SPI。

## 3. 模块边界与扩展

目标模块：`foundation`、`runtime-core`、`model-access`、`tools`、`context-memory`、`policy-safety`、`audit-receipts`、`persistence`、`extensions-autonomy`、`protocols-host`、`evaluation-ops`。目录可渐进迁移，新代码从边界生效：

- **过渡归属**：`src/kernel/core/**`=runtime-core；`src/contracts/**`=跨模块纯契约/端口；`config/**`、`composition/**`、`bootstrap/**`=启动/组合层；`adapters/model/**`=model-access；`adapters/tool/**`=tools；`context|retrieval|search/**`=context-memory；`security/**` 与 approval/sandbox/policy 适配器=policy-safety；`receipts|governance/**`=audit-receipts；`adapters/storage/**`=persistence；`protocols|workbench/**`、`adapters/mcp/**`=protocols-host；`plugin|skill|autonomy|evolution|capability/**`=extensions-autonomy；`eval|observability|maintenance/**`=evaluation-ops。其他暂未归属；这是逻辑归属，不是已搬迁，也不是 import 路径。既有违规登记债务，只减不增。
- `foundation` 只依赖自己；`runtime-core` 只依赖 foundation + 自己定义的端口（端口归消费方公开面；当前在 `contracts/ports/**` 的已声明端口沿用），**不得 import 具体 config/adapter/security/receipts/context/policy/skill/governance 实现、协议实现或运行时读 env**。
- 能力模块只依赖自己的实现、foundation、其他模块**公开 api/端口**；禁止相对路径/绝对内部路径穿透，`import type` 也不能穿透。协议只依赖公开 `HostFacade`/`AgentPort`，不 import kernel 内部；`protocolsSupport` 支撑面已删除，不得重建。
- 以能力模块聚合的依赖必须无环；文件级 0 环是底线，不是解耦证明。仅组合根可同时知道所有具体实现并装配。
- 模块用显式、有类型/具名的静态清单与贡献安装器（id、requires、config slice、ports/tools/eventObservers/hostAdapters）；**不得用 `ReadonlyMap<PortId, unknown>`/字符串 map 隐藏依赖**，必需与可选端口明确，缺失必需的审计/策略/安全端口必须启动失败。不扫描目录、不靠导入副作用自注册；组合根检查重复/缺失依赖、重复/缺失端口、未知配置并 fail-closed。模块可按 `api/domain/application/adapters/config/install/internal` 组织，不强制空壳分层。
- 模型：协议 codec 独立；HTTP/重试/熔断/计费/SSE/取消等复用共享机制。工具：只做工具贡献，审批/沙箱/调度/配对/打码/审计走共享执行链；安全策略是多个独立轴（落盘、改状态、只读、联网、plan 允许、需审批、串行屏障等），不得压成单一“只读/风险”枚举；每轴各自单一来源并保留已证实差异（plan 内写工具不是只读，联网工具 AskApproval 不放行，变更集与写文件集不同）。协议：只走公开宿主端口。存储：按真实替换边界定义小端口，不接口爆炸。
- 可选/重能力（浏览器、LSP、媒体、插件、eval）由自己的模块入口延迟加载、显式安装；缺依赖不得 fail-open，不停留在“声明了但没实现”的半接线。
- **目标设施尚不存在时**不得建空壳模块/假接口；只扩展现有 owner 的最小接线并登记 owner、移除条件与迁移任务，不新增平行 Set/枚举、第二框架或第二真相源。新增内置工具在 `TOOL_NAMES` 登记，由所属 `ToolPackage` 贡献。新增包接入 `composition/tools/builtinTools.ts` 的有序清单，逐轴核对已有安全规则。
- 公共面三层：Stable SDK / Extension SPI / Internal。**禁止向内部或等价 barrel 新增 `export *`**；`runtimePublic.ts`、`adaptersPublic.ts`、`contracts/public.ts` 冻结新增并逐步退役。不新增无期限别名/兼容 re-export；过渡只允许真实消费者+owner+移除条件/版本的薄委托，alpha 未承诺内部路径优先直接迁移。
- 契约只放跨模块/公开稳定类型；不要为每个内部 DTO/字段建中央微文件。出口只显式具名导出；公开符号变更需 API 分层/差异记录。

## 4. 配置与硬编码

- 值分类：**A** 部署/环境/秘密（env/密钥管理，启动层读）；**B** 运维/产品可调（超时、重试、TTL、批大小、并发、预算、开关）进 `ConfigSlice`；**C** 协议/领域常量（method/header/字段/错误码/RFC/枚举）用命名常量/字面量类型，**不进配置**；**D** 文案/模板归展示层。不是所有字面量都配置化。
- 每项 B 类配置唯一 owner、唯一 `ConfigSlice`（待迁移实现）：schema/类型、默认及依据、范围/枚举/跨字段校验、文件键/env 映射、文档、真实消费者、测试全部同源。
- **zod 尚未用于当前配置**，但仓库已依赖它；新 slice/迁入字段统一用 zod（不再引第三套引擎），schema/启动配置层不属于 foundation（foundation 仍只依赖自己的纯原语），内部 wire shape 继续用 Shape。同一字段任何时刻只有一个校验 owner：未迁旧字段沿用现有 Shape/configValidation owner，不得并行再写 zod/双校验；slice 基础设施未落地时只扩展现有 owner 最小接线并登记迁移任务；新 B 字段应建 slice。类型由 schema 推导，不手写多份同字段接口。`ResolvedConfig` 由 slices 组合；内部只注入窄类型，禁止大而全可选对象贯穿并手工透传。
- **一次启动一个 `ConfigSnapshot`**：已迁字段由 slice 解析；未迁字段由旧解析器/旧 codec 在启动层解析一次，生成无默认、无校验、无 env 读取的只读 legacy projection 供旧模块使用；运行时不得再次 `fromProcess()`/重读 env。回滚是回退提交/部署；若要运行时双路径必须两套完整启动路径且安全字段不得运行时双解析。优先级统一（建议显式参数 > 文件 > env 覆盖 > 模块默认），秘密只走 env/密钥管理。**运行时/核心不得读 env**；`KernelEnv` 仅限启动解析及确实构造子进程环境的适配器。启动层保留脱敏后的有效配置/来源摘要供回放审计；热更新只能是显式事件/策略快照替换，不得由后台 env 或被隐式重读改变运行策略。
- 新代码禁止在 `src/kernel/core/**` 等运行时新增 `RuntimeFlags.fromProcess()`；现有多处（Agent/StepToolExecutor/agentCompactor/agentLimits/sessionInjector/stepContextBuilder/loopGuard/taskComplexityClassifier/bootstrap 等）都是迁移债务，只减不增，不得复制为新模板。
- 未知键、非法类型、越界、跨字段冲突启动期 fail-closed；安全项/安全档位非法绝不静默回落；只对明确标注的非安全项显式回退并记录来源。
- 默认值只能在 schema/owner 定义一次，不得同时出现在适配器常量、ConfigBuilder、调用点 `??` 和 JSON。新增字段无 owner/consumer/测试/文档不得合入；旧键 codec 只能启动层只读投影，有弃用与删除计划。
- 禁止全局正则“字面量→配置”；按 A/B/C/D 分类迁移并测行为等价。协议常量命名不等于进配置。

## 5. 复用、正确性与安全

- 复用机制（配置组合、schema/错误、canonical/JCS/纯哈希、模型传输/重试/熔断、工具统一执行链、审计验证报告流程等），不合并不同协议 codec/验证规则/工具业务；不堆 `Utils` 万能包。共享内核小而稳定、纯、可测，基础层不得反向依赖领域/实现。
- “同类第二份”分级：安全/回执/预算/并发等关键不变量第二份即必须共享；一般逻辑先判是否同语义、有真实消费者/替换边界再抽，避免为表面相似造错抽象。新代码先查可复用项，PR 说明复用了什么/为何不能复用。
- 校验/安全：结构守卫 → 语义/跨字段/验签；`AttestError` + 机读错误码，禁裸 throw/空 catch/失败后返回假成功；外部未配置/不可用默认拒绝或禁用，不静默放宽。安全/审计关键观察者可经端口接入但**必须保持同步、顺序与 fail-closed**，不能改 fire-and-forget 可选失败。
- 不变量不可回归：事件 append-only/seq 可回放；每个 tool_call 必配 tool_result（异常补失败结果）；压缩同输入同字节/可重建；回执链单 issuer/连续 seq/前哈希链/JCS/签名/锚定字节一致。I/O、循环、缓冲、队列、等待、重试有界；传取消/清理定时器/订阅/句柄；可关闭对象幂等 close。时钟/随机/环境可注入，重复执行幂等或显式拒绝。

## 6. 测试、门禁、性能、提交

- 行为/契约测试经公开端口观察；配置 slice 有缺省/覆盖/非法/未知键/跨字段/安全回退矩阵；新服务测失败/超时/取消/拒绝/并发隔离；fake 构造注入，不靠静态 reset。重构前先写 characterization，结构迁移与行为修改分开提交；新模块先有消费者契约测试。
- 不得靠放水过门禁：不新增 any/裸 throw/console；不以新增 v8 ignore、降覆盖/安全阈值、上调 drift 预算、删失败测试/改期望过关。临时豁免需 owner/理由/到期条件，安全/fail-closed 不豁免（风险指标永不上调；体量项已退役为观察，不再有可提的预算）。
- 门禁防真实风险不是凑体量：不以 `src.lines/files/exportClasses` 或静态类数量为目标；优先模块依赖矩阵、core 具体依赖 0、配置 owner/consumer、公开面显式、扩展变更面、端口契约、性能基线。`src.lines/files/exportClasses/docs.bytes/scripts.lines` 已退役为 **只观察**（`drift:check` 仍打印实测但不阻断、不写回预算、不接受 note 提额），不再作为成功指标；风险指标（envSites/bareReads/bareThrows/unknownSites/sourceText/v8Ignores 等）仍只降不升。尚未机器强制的规则，评审现在即按其拒绝新增违规，登记迁移 fitness function。
- 性能先基线与容差：保持进程内直接引用，不引入反射/运行时构造；冷启动、每回合 p95、内存无无解释回退；静态缓存迁实例时保留实测收益（显式共享池/端口），不丢缓存；可选重包延迟加载。
- 每项工作一个 conventional commit；提交前干净树跑完整 `npm run verify` 并看尾部；同步导出/类型/配置/测试/脚本/文档/预算。规则变更同步本文件、skill、随包 harness-core 技能，并在 ADR 或 PR/变更说明记录取代的旧规则、迁移影响与待办；不引用不存在的 ADR 当依据。Win32/Git Bash 写文件按工具约定防 CRLF；复杂替换写脚本文件再执行，禁内联 `node -e` 转义。

## 7. 提交前自检

职责/文件内聚？只有纯计算用静态，I/O/编排/状态已实例注入且无静态测试钩子？core 没进口具体实现、协议或 import type 穿透？配置只有一个校验 owner/默认/消费者且运行时不读 env、过渡字段/接线已记迁移任务？值已按 A/B/C/D 分类？工具安全轴未被压成一个枚举？复用机制而非偶然相似，抽象有真实消费者？append-only/tool 配对/压缩/回执/安全同步语义未变且资源有界可取消？公共面显式且无新 wildcard/永久 shim？失败/负例/隔离/配置矩阵测试齐且未放水？性能有基线、`verify` 全绿？
