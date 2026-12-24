# AttestKernel 软件架构审计、A/B/C 方案比选与综合最优演进方案

> 对象：`D:\deepseek\attestkern-kernel`（`@attestkern/kernel` 0.1.0-alpha.65）
> 代码快照：**审计时点** 2026-12-19，HEAD `93ebd836` + 当时工作区的未提交改动（这些改动随后进入 `c11f16a1` 等后续提交；本报告保留审计快照口径）。复核时工作树已干净、完整 `npm run verify` 通过，后续事实以复核记录为准。
> 报告性质：只读审计与实施方案，不改产品源码；除明确标注“复核时”的数字外，下文行号/计数以审计快照为准，执行前必须先按阶段 0 重跑基线
> 结论口径：源码事实、静态度量、只读门禁与公开架构方法的交叉验证；不是完整运行态安全评审
>
> **当前进度**　先看[后续工作和验收条件](docs/OPTIMIZATION_BACKLOG.md#后续工作)。`b59b5b36` 已清零文件环、模块环、跨模块内部路径引用和核心具体依赖。`8f2673e2` 已通过原工程完整验证。[最终验收记录](docs/CONVERGENCE.md#阶段-63-架构验收)已核对前 20 个 PR，仍缺改造后连续 2 至 3 个真实功能或扩展 PR。下文保留原审计快照和分阶段方案。

---

## 0. 给决策者的结论

**这不是一个“缺少设计模式”的项目。恰恰相反，它已经有了端口、分层、组合根、值对象、门禁、审计链，也真的在认真防止安全退化。真正的问题是：这些设计更多停留在“目录和文档告诉我们应该怎样”，还没有变成“编译器、依赖图、构造函数和测试会强迫我们怎样”。**

当前系统的准确画像是：

> **一个保存得很好的内核不变量，包在一个四层大单体里；大单体内部的所有子系统已经连成一个环；大量本应是应用服务的逻辑被静态类包住；配置靠手工透传并已经开始漏；测试和门禁很强，但强在行数、文件和语句覆盖率，而不是职责边界。**

这不是靠“再引入一个框架”能解决的。应该把它演进成**边界可执行的模块化单体 + 单一配置模型 + 显式依赖注入 + 小而稳定的公开 API**。不建议把内核拆成微服务，也不建议推倒重写核心循环。

### 0.1 最重要的六个判断

| # | 判断 | 关键证据 | 后果 |
| - | ---- | -------- | ---- |
| 1 | **“零环”只在文件/粗层粒度成立，子系统粒度是一个大环** | `arch:check` 报 0 环；把运行时依赖聚合到 `kernel/<领域>` 后，**27 个子系统落在同一个强连通分量（SCC）**。`kernel/core` 直接依赖 config、context、governance、receipts、security、skill、supervisor 等 | 改配置、安全、回执都可能传导进主循环；所谓“core 只认端口”不成立，模块无法独立替换、独立理解 |
| 2 | **配置已经出现结构性的“声明未接线”风险** | 配置字段预算 132 个；`ConfigFactory.build` 150 行，内有多处“第九处漏透传”“此前各自被漏透传过”的注释；`StepRunnerDeps` 内有 57 个 `readonly` 字段，装配用条件 spread 填充 | 每新增一个能力都要穿过类型、校验、工厂、多个装配器和消费端；漏一处时 TypeScript 不报错，安全/功能静默失效。历史上已多次发生 |
| 3 | **配置不是一份 schema，而是两套平面和五种手写清单** | `docs/CONVERGENCE.md` 说“zod 单源”；但 `src/kernel/config` 中 **没有任何 zod 引用**。`AttestConfig`、`FileConfig`、`RuntimeLimits`、`KNOWN_KEYS`、`NUMBER_FIELDS`、各段 Validator 分别手写；`RuntimeFlags` 还直接读 `KernelEnv`，其注释明确说这些旋钮“不进用户配置 schema” | “声明、默认值、校验、文档、接线”发生漂移；同一行为受进程环境或配置两个入口影响；仅看持久化配置无法解释运行时行为 |
| 4 | **静态类泛滥的本质是“把应用服务伪装成命名空间”** | TS 类共 968 个，其中 **398 个纯静态类，占 933 个有方法的类的 42.7%**；静态方法约占 47.2%。纯静态类中有 **60 个直接 import Node I/O**、36 个接触 config/env 相关模块、10 个持有可变静态字段 | 静态调用表面简洁，实际依赖隐藏在 import 和文件系统里；难替换、难并行隔离、只能靠 `reset()`/可写静态字段做测试；静态类成为天然的“什么都往里放”的聚合点 |
| 5 | **过度碎片化和过度聚合同时存在** | `kernel` 1,948 文件、约 170k 行；`contracts` 770 文件但只有约 16k 行，324 个文件小于 500 字节；全 `src` 有 1,043/2,954 个 TS 文件小于 500 字节。另一方面有 117 个类超过 300 行、71 个方法超过 80 行 | 导航和 import 成本高、一个领域概念散落在许多微文件里；真正的领域边界却不存在。这是“按语法规则拆文件”，不是按可变化的设计决定拆模块 |
| 6 | **质量门禁很强，但衡量了错误的形状，且维护成本已很高** | 1,067 个测试文件、静态扫描到约 7,587 个 `test/it` 调用；467 个测试文件在 `tests/coverage`。全局覆盖率阈值 99% 行/99% 语句，411 处 `v8 ignore` 在预算册中。`god:check` 的 968 个类恰好顶到 699/700 行、24 方法、150/150 最长方法 | 高覆盖能给重构兜底，但大量测试与实现类绑定；结构一动就改数百测试。门禁让人“守阈值”而非“守职责”，没有阻止子系统成环、静态 I/O 扩散和配置漏接线 |

### 0.2 最终建议（先给答案）

采用**综合方案：以 B 的目标架构为终点，以 A 的节奏交付，以 C 的绞杀式局部替换技术控制风险**。

- **不整体重写**，不拆微服务，不新造依赖注入框架或服务总线。
- 主顺序：**先统一配置入口并冻结边界约束（阶段 1）→ 在限定范围内清理高风险不纯静态服务（阶段 2）→ 建立模块贡献并完成 core 端口隔离（阶段 3–4）→ 退役公开面/脆弱门禁（阶段 5）**。核心隔离是终局硬约束；阶段 1–2 只能做可注入的局部改造，不得新增 core 对具体实现的依赖。
- 目标不是“静态类等于 0”“文件越少越好”，而是：
  1. 任何跨模块调用只经过明确的公开接口；
  2. 任何 I/O、时间、随机、环境、缓存依赖都在构造处可见、可替换；
  3. 一项配置只有一个所有者、一个 schema、一个默认值、一个校验点，运行时只收到解析后的只读值；
  4. 主循环依赖稳定的小端口，新增模型/工具/协议不需要修改主循环；
  5. 稳定 SDK 和内部实现彻底分开，内部可快速演进而不用背上伪公共 API 的兼容义务。

粗略投入（**假设 3 名熟悉 TS 的工程师、1 名架构负责人兼职、正常业务不停，估算误差约 ±40%**）：推荐综合方案是 **6 个交付阶段（0–5）+ 持续运营（6）**，各阶段预算合计 **38 人周**（2+5+6+10+10+5）；按阶段依赖严格串行的日历关键路径约 **23–25 周**（阶段 2 取 3–5 周）。3 人并行只能在依赖允许处缩短日历工期，未做资源加载计划前不承诺 12–16 周；第一个可验证收益在 1–2 周内。**A 是止于有限治理的较早退出选项（约 8–12 人周）；B 是从 A 继续到终态的总预算（约 36–48 人周，包含 A 的产出，不另计）；C 全内核重写仅核心就超过 45 人周且需双维护，不建议。** 比选详见第 8 节。

---

## 1. 审计方法与基线

### 1.1 做了什么

1. 阅读 `README.md`、`docs/ARCHITECTURE.md`、`docs/CONVERGENCE.md`、`AGENTS.md`、项目技能中的编码铁律，以及 `package.json` 的脚本与门禁。
2. 读取 `scripts/archCheck.ts`、`boundaryCheck.ts`、`godClassCheck.ts`、`styleCheck.ts`、`vitest.config.ts` 和 `defaults/convergence-budget.json`，确认门禁实际测什么、不测什么。
3. 对 `src/**/*.ts` 与 `.mjs` 做 TypeScript AST 静态分析：类/方法、静态成员、行数分布、import 图、字面量、静态可变字段、方法体严格克隆。把文件级依赖聚合到 `kernel/<领域>` 和 `protocols/<协议>`，再做 Tarjan SCC。
4. 深读代表性的装配、配置、主循环、上下文、模型适配、回执验证、持久化与测试代码；阅读 `git log`、churn、审计时的工作区差异。
5. 执行只读结构门禁：`arch:check`、`boundary:check`、`god:check`、`style:check`，四项在审计时工作区均为绿色。
6. 做公开方法调研，见第 11 节；只采用可核对的原始来源。

**限制**：原审计阶段没有跑完整 `npm run verify`（它会执行 build、conformance、mutation、coverage、stress，可能改写产物且耗时长）；复核阶段已在当前树执行完整 `npm run verify` 并通过，但这不改写原审计快照数字。没有验证业务语义正确性、未扫描 Rust 原生层和完整二进制依赖；行数、类数包含审计时未提交改动，不能当作某个 tag 的发布声明。本文所有数量是用于架构定位的快照度量，不是新的门禁指标。

### 1.2 关键基线数据

| 指标 | 实测 | 官方门禁/说明 |
| ---- | ---- | ------------ |
| `src` 文件 | AST 全源 2,955（2,954 TS + 1 MJS） | 门禁 `src.files` **只计 TS**=2,954（复核时 2,954/2,954）；不能把含 MJS 的 2,955 直接与预算比 |
| `src` 总行数 | AST 全源（含 MJS/空行/注释）201,872 行 | 门禁 `src.lines` **只计 TS**，复核时为 201,556/201,560（余 4），两种口径不可直接比较 |
| kernel / protocols / contracts | kernel 1,948 文件约 170,075 行；protocols 221 文件约 14,480 行；contracts 770 文件约 16,262 行 | `docs/ARCHITECTURE.md` 机检快照 |
| TS 类 | **968** 个，全部带 `export` | `god:check` 同样扫到 968 |
| 纯静态类 | **398 / 933 个有方法的类 = 42.7%** | 非官方指标；指“有静态方法、无实例方法、无实例属性”的类 |
| 静态/实例方法 | 约 2,559 静态 / 5,420 总方法 = 47.2% | AST 统计；含 1 个 `.mjs` 的小幅影响，量级不变 |
| 行的分布 | 231 类 ≤50 行；488 类 ≤100 行；117 类 >300；63 类 >400；19 类 >600；0 类 >700 | `god-class-budget.json`: maxLines 700 / maxMethods 24 / maxMethodLines 150 |
| 最长类/方法 | `ConfigValidation` 699 行；`ConfigFactory.build` 150 行；最长方法共 14 个 >120 行 | 恰好卡在基线边缘 |
| 文件粒度 | `contracts` 770 文件中 **324 个 <500 B**；全 `src` **1,043/2,954 个 <500 B**（35.3%），1,596 个 <1 KB（54%） | 典型“一类型一文件” |
| 运行时依赖环 | 文件级 0；跨层违规 0 | `arch:check` 绿 |
| 子系统环 | 只看运行时边：**27 个内核/协议子系统同一 SCC**；加上 `import type` 后最大 SCC 为 30 个节点 | 自建聚合图；文件级 0 不能推出子系统无环 |
| 高扇入 | `contracts/errors/attestError.ts` 208；`errorMessage.ts` 138；`logger.ts` 135 | 错误、日志、工具名是广泛依赖的公共面 |
| 高扇出（具体逻辑文件） | `ConfigToolRegistry` 80；`Agent` 38；`Runtime` 35；`StepToolExecutor` 33 | `runtimePublic` 126 是桶文件，不计入具体逻辑耦合 |
| 配置 | 预算字段 **132**、env 名称 98、env 直读点 1、未分区裸读 0 | `convergence-budget.json`；但见第 4 节：单源只是目标，不是事实 |
| 配置目录 | 84 文件、约 406 KB；`ConfigValidation` 单类 699 行、22 静态方法、最长 113 行 | `kernel/config` |
| 高风险字面量粗筛 | 空值合并/逻辑或回退后直接跟字面量 **966** 处；带字面量默认参数 **83** 处；字符串/数字 `case` 201 处；与数字字面量的比较 1,933 处 | 这是**粗筛**，包含大量合法协议常量，不能全部配置化；用于定位候选 |
| I/O 与静态 | 181 个源码文件直接 import `node:fs/child_process/net/http` 等 I/O 模块（不含纯 `node:crypto`）；其中 **60 个纯静态类**直接 import 这些 I/O 模块；36 个纯静态类接触 config/env；全仓 20 个类含可写静态字段（其中 10 个纯静态） | 60 不代表 60 个错误，有些是启动期安装器或平台适配器；但说明 I/O 没有集中在适配器边界 |
| 测试 | 1,067 个 `.test.ts`；静态匹配约 7,587 个 `test/it` 调用；`tests/coverage` 467 文件（43.8%） | AST/文本扫描，不等于实际执行数 |
| 覆盖率门禁 | 全局 lines/statements 99%、branches 98%、functions 99%；多个目录和单文件地板 | `vitest.config.ts`；411 个 `v8 ignore` 预算 |
| Git 速度与历史 | 首次提交 2026-11-02，到 2026-12-19 共 **1,005 个提交**；`docs/ARCHITECTURE.md` 被触及 349 次、配置预算 176 次 | 说明这是一个 47 天内高速长成的系统，不是多年遗留系统；问题主要是“高速增长后的结构回填” |

### 1.3 必须先说清楚的“做对了什么”

如果只列问题，会误导后续决策。以下资产应视为不能回归的基线：

- **分层意图正确**：contracts 作为叶子、protocols 经 `protocolsSupport` 取内核能力、kernel 不反向依赖 protocols（除了已登记例外）；文件级运行时图确实 0 环、0 跨层违规。
- **关键不变量有真实的机制和测试**：append-only 事件日志、`tool_call`/`tool_result` 配对、压缩确定性、回执链线性；`SessionStateStore` 按会话归属状态，回合/步对象按需新建，设计方向正确。
- **副作用入口有收敛意识**：工具走 `ToolExecutionGate`，非工具副作用走 `EffectExecutor`；`ToolResultPipeline`、`ToolExecutionGuard`、`ResultRecorder` 等把横切逻辑拆开，这说明“组合 + 责任链”在本仓是能落地的。
- **已有的好扩展点**：`ModelAdapterRegistry` 用一张表替换了原先多处的适配器分支；`TurnPolicy`、`ToolResultPipelineOptions` 等选项对象体现了收拢配置面的努力；`ToolExecutionGate` 已是一条共享执行链。
- **fail-closed 文化强**：默认拒绝审批、缺失内置数据即抛错、错误码机读、门禁有 0 容忍项。这是安全内核最有价值的资产，后续任何“解耦”都不能为了灵活而放松它。
- **测试数量与约定测试很扎实**：高覆盖、property/integration、变异门、协议 conformance 是重构安全网；问题只是测试形状要调整，不是“测试太多应删掉”。

---

## 2. 目标架构：先把“边界”定义成可执行的东西

### 2.1 设计原则

1. **按变化原因/信息隐藏拆模块，而不是按语法种类拆。** 一个模块隐藏的是一个设计决定：模型协议变化藏在模型接入模块，策略变化藏在安全模块，审计格式变化藏在审计模块。依据 Parnas 的信息隐藏准则，模块的接口应尽量少暴露内部实现决定，而不是按处理步骤切。
2. **保留模块化单体，暂不拆分布式服务。** 进程内调用便于保持现有原子性、回执顺序和安全裁决同步性。需要的是“严格边界”，不是“网络边界”。Shopify 的模块化单体实践也表明，先在同一部署单元内按业务域组织并强制执行公开接口，可以获得大部分可维护性收益，而无需承担分布式系统的延迟、一致性与运维成本。
3. **依赖倒置只在真实边界使用。** 端口用于会被替换的外部/模块边界：模型、存储、事件、模型网络、时间/随机、策略、审计 sink。内部协作如果只有一个实现且不被替换，不需要为每个类造一个接口。端口过多本身就是维护成本。
4. **pure core, imperative shell。** 纯计算/校验/值对象保持不可变纯函数（本仓可用带私有构造的静态类）；I/O、时间、环境、缓存、生命周期和跨对象编排必须是实例，通过构造注入。
5. **静态合法，但“静态服务”不合法。** 不以 `static` 关键字数量做目标；以“依赖是否显式、状态归属是否明确、是否可替换”做判据。
6. **唯一事实源。** 配置、默认值、校验、文档、运行时值由同一个声明生成或导出；不维护可手改的第二份数字。历史原因写短 ADR，不写进无限增长的生产代码注释。
7. **公开面最小化。** 稳定 SDK 小而明确，扩展 SPI 清晰版本化，内部类不再因为“在 barrel 里 export *”而获得事实上的兼容义务。
8. **每个抽象都要有证据。** 至少有一个真实替换点（模型/存储/策略/协议）或两个及以上的语义相同的消费者；否则先不抽。避免把当前“每个微类型一个端口”的做法反向变成另一种教条。

### 2.2 目标模块地图（逻辑模块，不是马上拆 npm 包）

> 下面是**逻辑边界与允许依赖方向**。迁移期间目录可以暂时不动，先在清单和测试里定义模块；不要在第一步就搬 2,955 个文件。

```text
                         ┌──────────────────────────────────────┐
  Host / CLI / SDK ────▶ │      SDK Facade + Composition Root    │
                         │  AttestKernel / module installer      │
                         └───────────────┬──────────────────────┘
                                         │ 只装配公开模块贡献
        ┌────────────────────────────────┼─────────────────────────────────┐
        ▼                                ▼                                 ▼
┌──────────────┐   ┌───────────────────────────────┐   ┌────────────────────────┐
│ Model access │   │       Runtime Core            │   │ Protocol / Host adapters│
│ provider     │   │ Session→Turn→Step→Tool loop   │   │ MCP / ACP / AG-UI / A2A │
│ codecs/router│◀─▶│ ports: Model/Tool/Context/...  │◀─▶│ 只依赖 HostFacade      │
│ retry/cost   │   │ 不 import config/adapters     │   │                        │
└──────┬───────┘   └──────────────┬────────────────┘   └───────────┬────────────┘
       │                          │                                │
       ▼                          ▼                                ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ 可替换能力模块（各自拥有 config slice、实现、领域规则、安装贡献）            │
│  tools/tool packs   context-memory   policy-safety   audit-receipts        │
│  persistence        extensions/autonomy   evaluation/ops（可独立包）         │
└────────────────────────────────────────────────────────────────────────────┘
       │
       ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ Foundation：纯类型/错误码/时钟与 ID 端口/Shape/规范 JSON/事件信封/结果       │
│ 无业务、无 I/O、无进程环境；稳定、小面、可被所有模块依赖                     │
└────────────────────────────────────────────────────────────────────────────┘
```

**模块依赖规则：**

| 模块 | 负责的设计决定 | 必须拥有的公开面 | 禁止依赖 |
| ---- | -------------- | ---------------- | -------- |
| `foundation` | 公共值类型、错误/问题码、规范 JSON、时间/随机/ID 端口、schema 组合子 | 少量纯类型/纯函数/值对象 | 任何适配器、环境、业务模块 |
| `runtime-core` | 会话/回合/步的状态与执行顺序、事件产生、工具批编排 | `AgentPort`、会话/回合事件、核心端口（模型/工具/上下文/策略/审计/存储） | 具体 config、适配器、协议、审计实现、安全实现、任意进程环境 |
| `model-access` | 模型协议编解码、路由、重试/熔断/计费装饰 | `ModelPort` 实现与 provider 描述 | 不依赖 runtime-core 内部；只依赖端口与自己的配置 slice |
| `tools` | 工具定义/工具包/工具注册贡献 | `ToolPort`、工具贡献描述、工具级配置 | 不绕过统一执行/策略/审计出口；不直接 import 核心内部 |
| `context-memory` | 上下文投影/压缩/检索/长期记忆 | `ContextPort`/检索/记忆端口实现 | 不 import Agent/Turn 内部 |
| `policy-safety` | 审批、沙箱、能力、污点、RBAC、SSRF 等裁决 | 同步、fail-closed 的策略端口/安全服务 | 不依赖协议/展示层；不能 fail-open 降级 |
| `audit-receipts` | 事件签名、回执链、审计包、时间戳/信任根 | 审计 sink/observer、验证端口 | 主循环不 import 其实现；纯 JCS/哈希归 foundation |
| `persistence` | 存储/事件日志/检查点/附件/缓存持久化 | `StoragePort` 等 | 不依赖上下文/协议内部 |
| `extensions-autonomy` | 技能、插件、工作流、演化等可选能力 | 扩展清单/执行贡献 | 不进入核心默认路径，除非显式安装；不碰内部容器 |
| `protocols-host` | MCP/ACP/AG-UI/A2A/Workbench 等外部协议与宿主适配 | 协议入口、HostFacade 适配 | 不复用 kernel 内部相对路径；只通过公开 host 端口 |
| `evaluation-ops` | 评测、长任务基准、运维工具、指标 | 独立入口/数据契约 | 不成为 runtime 的强依赖；可独立发布 |

**硬规则（未来由 `arch:check` 测试，而非仅文档）：**

1. 模块只能 import 自己的内部、`foundation`、以及自己在清单里声明的**公开入口**；禁止相对路径穿透别的模块内部。
2. `runtime-core` 的允许依赖只有 `foundation` 和本模块声明的端口定义；`import type` 也不能指向具体实现模块。只有组合根可以同时知道所有模块。
3. 组合根只依赖每个模块的 `install/contribute` 公开入口，返回有类型的贡献；模块之间不得共享可变单例。
4. 不允许 `kernel -> protocols` 和 `protocols -> kernel/protocolsSupport` 的例外长期存在：协议模块依赖公开的 `HostFacade`；组合根安装它。旧的支撑 re-export 文件随迁移删除。
5. 模块依赖关系必须**无环**（跨模块无环；模块内按类/包内聚，不强制禁止用于类型的局部协作边，但不能绕接口穿透实现）。
6. 模块边界之外的内部符号不出现在稳定入口/barrel 中；测试可以用内部路径，但生产模块不得这样做。

### 2.3 模块的形状：按领域内聚，不再“一类型一文件”

每个模块是一个垂直切片，**不需要每个文件夹都强制存在**：

```text
<module>/
  api/           # 模块公开入口：端口、DTO、贡献描述；只显式导出
  domain/        # 纯值对象、规则；无 I/O、无环境
  application/   # 用例/有状态服务；构造注入端口；实例类
  adapters/      # 文件/网络/数据库/第三方实现；实现端口
  config/        # 该模块的 ConfigSlice：schema+默认值+env 映射+校验+文档
  install/       # 返回本模块贡献的安装器（工厂/描述符）
  internal/      # 可选：内部类型与实现，不对外导出
```

- **不再一类型一文件**：一个领域概念相关的 `Request`/`Result`/`ProblemCode`/小值对象放同一文件，导出的名字仍然精确；大公共类型才拆。现行 `contracts` 里很多 150–500 字节的文件应回归到所属模块，不再全部堆到中央叶子层。
- **contracts 的新定位**：只放真正跨模块/公开 SDK 的稳定契约，以及 foundation 的纯公共类型；不再为每个内部 DTO 建中央文件。内部模块自己的输入/输出类型留在模块 `api` 或内部。
- **模块之间传递的数据用不可变、无行为泄漏的 DTO/值对象**；不要跨模块传整个 `ResolvedConfig` 或 runtime 的大对象。
- **模块安装协议（目标示意；具体类型/文件在 ADR 与实现时决定，当前尚未存在）**：

```text
interface KernelModule {
  readonly id: string;
  readonly requires: readonly ModuleId[];      // 依赖的模块/必需能力，具名类型
  readonly config: ConfigSliceDescriptor;      // 本模块唯一配置声明
  readonly install: (ctx: ModuleContext) => ModuleContribution;
}

interface ModuleContribution {
  readonly model?: ModelPort;                  // 具名强类型字段（或泛型 PortToken<T> 的类型化注册表）
  readonly auditSink: AuditSink;               // 必需依赖不用 optional；由模块契约静态约束
  readonly tools?: readonly ToolContribution[];
  readonly eventObservers?: readonly EventObserver[];
  readonly hostAdapters?: readonly HostAdapterContribution[];
}
```

- **禁止 `ReadonlyMap<PortId, unknown>`、字符串端口 key 或运行期 `as` 断言来替代依赖类型**；那等于把服务定位器重新包装。贡献必须用有名称的强类型字段，或用泛型 token 的 builder 保持类型；每个模块声明 required/optional，缺失或重复的必需端口启动失败（尤其是审计/策略/安全 sink，不能因 map 里没有就静默跳过）。端口接口归消费它的 `runtime-core` 公开面所有，能力模块单向依赖并实现它。
- `ModuleContext` 只提供已解析的已注入服务（时钟、读取器、日志器、本模块 config slice），**不是**一个可按字符串 `get()` 的服务定位器。
- 组合根按静态清单逐个调用 `install`；验证重复 id/缺失依赖、重复/缺失必需端口、未知配置键；把贡献显式传给 runtime-core 或 host；不扫描目录、不靠副作用自注册（避免启动顺序和测试不确定）。负例测试至少覆盖缺少必需 audit sink、重复提供、错误 token。
- 第三方插件使用单独、小得多的 `ExtensionSpi`；它收到的能力是宿主显式授权的，不是内部容器。

### 2.4 如何扩展：用三条真实扩展路径验收

#### 路径 1：新增模型厂商/协议

**现状**：要改 `contracts` 的 `MODEL_ADAPTER_IDS`、验证枚举、`defaults/endpoints.json`、`modelAdapterRegistry.ts`、`ConfigBuilder`、provider preset 以及多处测试；`ModelAdapterRegistry` 的注释已经记录了“此前分支在三处各写一遍”的历史，说明表化方向对，但表还位于中心。

**目标**：
1. 在 `model-access` 模块新增一个只负责协议映射的 codec（请求编码、响应解码、工具调用格式、usage 归一化、流式事件）；不需要重写重试/熔断/计费/HTTP 错误分类（这些是已有装饰器/共享传输）。
2. 在模块自己的 provider 描述清单登记 id、端点和凭据*环境变量名*（敏感值不进仓库），配置 slice 的枚举由描述清单生成/类型锁死；用户仍可通过文件覆盖 endpoint/model。
3. `install` 返回该 codec 的贡献；组合根自动得到配置片段与构造工厂。
4. 增加该 codec 的协议 conformance、流式完整性、错误分类/取消/超时测试。
5. **不需要修改** runtime-core、Agent、TurnRunner、ConfigFactory 的字段列表或全局校验分支。

#### 路径 2：新增工具或工具包

- 工具包作为独立贡献：声明名称、schema、风险类别、是否需要审批/沙箱/文件系统/网络、结果类型和可选 UI 呈现；统一执行链、配对、审计、事件、结果打码由 core/tool runtime 负责，工具实现不重复判决。
- 启用/禁用及超时/限额来自本工具包配置 slice 或依赖的安全模块配置；不再向 `ConfigToolRegistry` 的 80 个 import 列表和 `ConfigFactory` 加分支。
- 若工具包依赖可选重包（浏览器、LSP、媒体），只有该模块安装入口 import 它，并通过动态 import 或可选依赖入口延迟加载；未安装时绝不出现“声明了配置但没有实现”的半接线状态。

#### 路径 3：新增协议/宿主入口

- 协议实现只依赖公开 `HostFacade`/`AgentPort`、事件流和撤销/取消契约；不 import `kernel/core/agent.ts` 等具体实现。
- 由组合根按宿主选择安装；MCP 桥接的特例删除。协议适配层负责传输、schema、分页、重连；业务裁决复用现有服务。
- 协议 conformance 作为该模块的合同测试，不成为 core 的依赖。

**验收扩展性的方法不是画图，而是做三个可重复的“扩展演练”**：各用一次小 PR 新增一个假 provider / 假工具 / 假协议适配器，记录修改文件数、是否修改 `core/`、是否修改中央配置/注册表、需要多少测试。目标是后两项为 0，且无需编辑任何手工白名单。可用测试夹具在 CI 自动检查“扩展模块不触碰 core”。

### 2.5 状态与生命周期归属

现有三层生命周期方向很好，应保留并更明确地应用到所有基础设施：

| 生命周期 | 可持有的状态 | 目标载体 | 反例（应清理） |
| -------- | ------------ | -------- | -------------- |
| 进程/组合根 | 只读内置数据、明确的共享资源池（大索引缓存、连接池、文件锁） | 由组合根创建并注入的 `SharedInfrastructure` 实例；生命周期可关闭 | `RepoMapEngineProvider.shared` 这种隐式进程单例；测试专用 `reset` |
| Runtime/AttestKernel | 配置快照、能力服务、每运行实例的缓存/注册表、共享策略实例 | Runtime 容器（**类型化字段**，不是字符串 map）内的实例 | `ModelRequestHash.slots`、`ProjectInstructions.defaultReader` 这类跨 Runtime 的静态状态 |
| 会话 | 上下文前缀计量、工具稳定集、压缩游标、会话级校准/预算 | `Session`/`SessionStateStore`（保持现状） | 模块级 `WeakMap` 缓存伪装成会话状态 |
| 回合 | 回合预算、完成判定状态、成本信封、逐步读数 | 每回合新建的 `TurnRunner` 及其实例协作者 | 把失败回合的读数留给下回合 |
| 步 | 本步投影、usage、工具批结果 | 每步新建的 `StepRunner` 等 | 复用可变静态缓冲区 |

**时间、随机、文件读取、网络、环境**都是依赖，不是工具函数：构造注入 `Clock/IdGenerator/RandomSource/ArtifactReader/EnvSnapshot`，纯函数部分的哈希/规范化可继续静态。测试用 fake 替换，不通过修改静态可变字段来“注入”。

---

## 3. 问题诊断（按严重度，而不是按文件）

### P0-1　子系统级依赖成环，端口倒置没有落到主循环

**事实与证据**

- `npm run arch:check`：2955 文件、运行时环 0、跨层违规 0；说明现有检查证明了它检查的东西。
- 把 import 聚合到 `kernel/<领域>`：运行时边下 **27 个节点同属一个 SCC**，包括 `kernel/core`、`config`、`context`、`adapters`、`security`、`receipts`、`observability`、`skill`、`retrieval`、`subagent`、`supervisor`、`governance`、`evolution`、`protocols/a2a`、`protocols/mcp` 等。加入 `import type` 后最大 SCC 为 30 个节点。
- `src/kernel/core` 的运行时出口直接指向（节选，均非 `import type` 的纯接口）：
  - `agent.ts` → `config/configSections.ts`、`config/kernelEnv.ts`、`context/tokenEstimatorCalibrator.ts`、`governance/policySnapshotBuilder.ts`、`receipts/auditRecorder.ts`、`receipts/authorizationLedger.ts`、`security/calibrationUnitsJournal.ts`、`security/capabilityLedger.ts`、`security/capflowPolicy.ts`、`skill/skillRegistry.ts`
  - `stepToolExecutor.ts` → `security/enforcementModeResolver.ts`、`security/provenanceTracker.ts`、`supervisor/supervisorHealthSignal.ts`
  - `agentStepAssembler.ts` → `config/contextPolicyConfigValidator.ts`、`config/retrievalContextConfigValidator.ts`、`context/contextCompactor.ts`、`context/retrievalContextSupply.ts`、`observability/toolResultBudgetMeter.ts`
  - `turnRunner.ts` → `autonomy/workflowStepResults.ts`；多个 core 文件直接 import `receipts/jcs.ts`（纯规范化却放在 receipts 模块）。
- 子系统互边不只是单向：`kernel/core ↔ kernel/config` 有 13/16 条文件级边（双向），`kernel/core ↔ kernel/security` 29/1，`kernel/core ↔ kernel/autonomy` 4/1。文件级 Tarjan 不报环，是因为一个方向的边被拆成多个文件/被类型边掩盖，不等于模块依赖可理解、可替换。
- 文档 `docs/ARCHITECTURE.md` 写“core/context 只认端口、只有组合根可同时依赖端口与适配器”；实际 core 直接 new/import 了安全台账、校准器、审批策略、配置视图、回执记录器、技能注册表等。**端口的数量很多，但主循环没有真正依赖端口。**

**根因**

1. 分层只定义了 4 个粗层，`kernel` 内部没有任何可执行的权限矩阵；只要不跨层，任何 kernel 模块都能互相 import。
2. 功能以“横切能力”方式不断加进主循环：审计、校准、安全、治理、技能、检索各加一个字段/协作者，缺一个应用服务边界就加一层；`StepRunnerDeps` 57 个字段就是结果。
3. “契约住 `contracts`”被理解成“所有类型都先搬去 contracts”，但实现仍在 kernel，端口没有减少具体依赖；而且组合根为了接线还要反过来 import 具体实现，形成实际环。

**导致的情况**

- 改一个安全策略的内部实现、回执格式或上下文预算算法，都可能使主循环编译失败或回归；无法按模块单独替换/理解/测试。
- “可嵌入、模型中立、可替换端口”的承诺在公开层成立，但在组合后的系统内部被大量具体依赖抵消。
- 架构门禁绿灯会给出错误安全感：它只证明没有文件级运行时环，不证明依赖倒置。

**必须达到的状态**

- `runtime-core` 不 import `config`、`adapters`、`security`、`receipts`、`governance`、`skill` 等实现模块；它只依赖自己定义的端口和 `foundation` 纯类型。
- 组合后的能力模块图跨模块无环；旧的四个粗层检查保留但升级为“能力模块矩阵 + 公开入口”检查。
- 这是重构的第一优先级；其他清理必须在它划定边界后进行，否则只是把耦合换个位置。

---

### P0-2　配置不是单源：声明、默认值、校验、环境、装配各自手写

**事实与证据**

- `docs/CONVERGENCE.md` 第 16 行写：“**一份配置 schema**：zod 单源生成类型、默认值、校验、文档；env 只作覆盖层”。实际 `src/kernel/config/**` 中 **`from 'zod'` / `z.object` 零匹配**；zod 只在 MCP 相关 3 个文件里出现。配置校验靠：
  - `ConfigValidation`（699 行、22 个静态方法）里 20+ 个手写 Validator 的数组；
  - `ConfigFieldGuard.validateEnumFields/validateStringFields/validateNumberFields/validateBooleanFields`；
  - `configErrorValues.ts` 里的 `KNOWN_KEYS`、`ENUM_VALUES`、`SANDBOX_STRENGTH`；
  - `configFieldSpecs.ts` 的 `NUMBER_FIELDS`；
  - `ConfigKeyAliases` 兼容旧键；
  - 各段独立 validator（permission、ssrf、capability、media、plugin 等至少 20 个）。
  也就是说，“单源”目前只是文档里的目标，实际至少有**类型接口、键清单、数值清单、枚举清单、Validator、默认值、文档**多份人力维护源。
- 配置预算 132 字段、98 个 env 名称。`AttestConfig` 是一个巨大的可选字段接口（462 行文件），`ResolvedConfig extends AttestConfig` 让“可选声明”与“已解析结果”共享类型：一个字段即使没有装配，TS 也不会报错，因为接口本来就允许缺省。
- `ConfigFactory.build`（150 行）用大量展开和条件 spread 把字段拼进返回对象，注释直接记录了重复发生的事故：
  - 第 146 行：“备用模型透传（声明未接线教训同款——此前 stepRunner 消费此字段却无任何装配点）”；
  - 第 159 行：“这些段此前各自被漏透传过（`media` / `a2a` / `decisionEngine` 都真出过事），故显式成组”；
  - 第 165 行：“值被静默丢弃 ⇒ 护栏在生产路径上**永不可达**（第九处「声明未接线」）”；
  - 第 238 行：“否则「配置里写了」而 agent 读不到——本仓已出现过九次同形态的「声明未接线」”；
  - 第 246、290、309、345 行又是同类修补记录。
- **第二套配置平面**：`RuntimeFlags` 的注释（`src/kernel/core/runtimeFlags.ts`）明确说“这些旋钮不进用户配置 schema”；它从 `KernelEnv.current()` 读 `ATTESTKERN_*`，默认值直接写在 getter：
  - 第 41 行 `skillBudgetChars` 缺省 `12_000`；
  - 第 88 行 `loopMaxMs` 缺省 `8 * HOUR_MS`；
  - 第 93 行 `loopSoftMs` 缺省 `30 * 60_000`。
  `Agent` 构造时 `RuntimeFlags.fromProcess()` 且冻结环境副本（`agent.ts` 78–80 行）；`StepToolExecutor` 也直接 `RuntimeFlags.fromProcess()`（第 73 行）。这使同一 `AttestConfig`/同一会话记录在不同进程环境中可能表现不同，主循环又无法把全部运行输入归到已解析配置/策略快照里。
- **默认值分散在四种地方**：
  1. `defaults/*.json`（limits、endpoints、providers、ssrf、texts 等）；
  2. 适配器/领域的硬编码导出常量：`DEFAULT_RETRY_POLICY`（`retryingModel.ts` 22 行）、`DEFAULT_SPILL_MAX_FILES=512`、`DEFAULT_SPILL_MAX_BYTES=64MB`（`fileSpill.ts`）、`DEFAULT_GOAL_MAX_ITERATIONS=10`（`goalRunner.ts`）；
  3. `ConfigBuilder` 里的私有常量/默认：`DEFAULT_SPILL_DIR='.attestkern/spill'`（第 60 行），重试/目标/存储默认值在 180、181、485、532 行再拼；
  4. 调用点兜底：966 个字面量兜底 + 83 个默认参数候选，例如浏览器 `request.timeoutMs ?? 5_000`（`playwrightBrowserSession.ts` 346 行；其 action 超时另有 `DEFAULT_TIMEOUT_MS`、`this.options.actionTimeoutMs`、请求级覆盖四层），嵌入批大小 `options.batchSize ?? 64`、flush 阈值 `?? 512`（`diskCachedEmbeddingAdapter.ts` 122–123），WASM 默认超时 `?? 2000`（`builtinWasmRunner.ts` 86 行）。
- **环境提升被零散“补丁”进模型**：`ConfigBuilder` 同时 import 30 个具体模块，其中包括模型装饰器、存储、沙箱、LSP、HTTP 默认、审批等；`ConfigFactory` 还 import 了多个具体装配/工具模块。`StepRunnerDeps` 的字段来源同时有 `sections.*`、`deps.runtime.*`、`turn.*`，且 `AgentStepAssembler` 注释自己承认“条件字段一律用条件 spread（字段放错对象在编译期不可见，故分组集中在一处便于复核）”（155–157 行）、“字段放错对象曾因 spread 绕过 TS 超属性检查”（175 行）——这意味着**编译器和类型系统抓不住真实接线错误**。

**导致的情况**

- 新增能力时，典型的改动路径是：类型字段 → `FileConfig`/`KNOWN_KEYS` → 某 Validator → `ConfigFactory`/`ConfigBuilder`/StackAssembler → `ResolvedConfig` → 某个 Deps → 消费点 → 测试/文档/预算。少任一环可能编译通过且静默失效；仓内已发生九次以上同类事故，说明这是系统性问题，不是个人疏忽。
- 运维写进配置的值可能被环境平面覆盖、或者只进日志没进真实调用；可审计性被削弱：一个 run 的实际输入不能由持久化配置 + 输入唯一解释。
- “可改数据不改代码”的承诺部分成立（limits/端点），但大量可调参数仍是代码字面量，用户无法在不改源码的情况下调整超时/批大小/重试。
- 三套相关术语（`FileConfig`/`AttestConfig`/`ResolvedConfig`/`ConfigSections`/`RuntimeFlags`）让贡献者无法确定新字段应写在哪里；每一项都增加 Review、预算和文档成本。

**必须达到的状态**

见第 4 节的配置目标模型。简言之：**外部配置输入（文件/程序参数/环境）→ 每个模块拥有 schema+default+env 映射+校验的 `ConfigSlice` → 组合根一次性解析成不可变的模块配置对象 → 运行时只接收已解析 typed slice**。没有“可选字段大对象贯穿主循环”，没有运行时读环境，没有手工透传，默认值只有一个定义。

---

### P0-3　静态函数泛滥：不是语法问题，是隐藏依赖和状态归属问题

**事实与证据**

- TS 类 968 个，纯静态类 **398 个**，占所有有方法类的 42.7%；静态方法约占 47.2%。
- 很多不是纯计算，而是有 I/O/流程/生命周期的应用服务：
  - `ConfigValidation`（699 行、22 static）直接 `import { existsSync, readdirSync, readFileSync } from 'node:fs'`，校验过程中可能读文件；同时是校验编排中心。
  - `AuditPacks`（676 行、10 static，直接 `existsSync` 查路径）、`AuditBundles`（630 行）、`Rfc3161Verifier`（677 行、13 static，最长方法 150 行）承担验证工作流、证书链/签名/锚定校验中的多个步骤。
  - `ProjectInstructions`（485 行，含 `public static defaultReader`）在 `src/kernel/context/projectInstructions.ts:18` 把可变读取器挂在类字段；静态缓存清理入口 `clearProjectInstructionsCache()`（416 行）用于隔离。
  - `ModelRequestHash`（138 行）在 `modelRequestHash.ts:40` 有 `private static slots`，按请求首消息对象做进程级 LRU；注释自述“同一进程里多会话交错推进时各占一槽”。
  - `RepoMapEngineProvider` 在 `repoMapEngineProvider.ts:41/62` 有 `WeakMap users` 和 `static shared`；`reset()`（81 行）说明测试隔离依赖全局重置。这个缓存本身有真实性能价值（注释记载全仓索引约 8.6s），问题不是缓存存在，而是**生命周期、所有权和注入关系没有显式化**。
  - `RetryingModel.realDelay`（`retryingModel.ts:231`）是静态可写延迟函数，`LiveSessionRewindRegistry.scopes` 是 `WeakMap` 单例；测试通过改静态字段/重置取得确定性。
- 静态类中还包含很多本可接受的小工具/值计算（`Jcs`、`Canonical`、`Crc32`、shape 守卫、文本/编码 helper）。它们不是缺陷本身；如果强制全部实例化只会增加仪式。
- **“禁 `function` 关键字 + 一文件一类”的编码规则在制造静态壳。** 例如 `ProjectInstructions` 类注释直接说“收拢本模块原顶层内部函数（C7 顶层函数收敛），提供统一命名空间”；`Container.nameOf` 注释说“本仓铁律不允许 src 顶层函数，所以做成静态私有方法”。把模块级纯函数机械改名为 `Class.staticMethod` 只满足了风格机检，并没有带来对象职责、封装或可替换性，反而让 I/O 流程看起来像一个无状态工具类。

**导致的情况**

- 依赖只能从 import 和阅读方法体发现，构造函数不表达它需要什么；调用方无法在测试中自然替换，只能在全局 setter/reset 上做手脚，并发测试和同进程多 Runtime 互相污染。
- 同进程多个 `AttestKernel`/子代理共享静态缓存或测试 override，可能出现跨会话缓存/策略污染；即使当前失效条件写得对，生命周期仍靠隐式约定。
- 静态方法容易被当作“无状态所以随便放”，类膨胀到 600–700 行；方法只能通过静态 import 串联，难以单测纯逻辑之外的部分。
- 新能力自然选择“再建一个 `XxxService` 静态类”，复制了现有病症。

**必须达到的状态**

保留纯值/纯计算的静态类；**清理掉的是“有副作用/依赖/生命周期的静态服务”和可写全局状态**。分类与迁移 recipe 见第 5 节。目标不是 0 个静态类，而是：主循环与业务路径上不出现通过静态方法直接触达 I/O、环境、时间、缓存或具体适配器的服务；所有可变状态有明确的最外层所有者（进程/Runtime/Session/Turn/Step）。

---

### P1-1　“大内核 + 微文件”：边界位置错了，碎片化只是症状

**事实与证据**

- kernel 1,948 文件、170,075 行，占源码约 84%；仅 `kernel/adapters` 就 578 文件、2.3 MB，`kernel/core` 184 文件、868 KB。一个逻辑内核包含主循环、工具、检索、回执、策略、演化、工作台、插件、媒体、LSP、原生桥、评测……没有任何可执行的子域边界。
- 与之相对，`contracts` 770 文件、16,262 行，平均 21 行/文件；324 个 <500B；全 src 2,954 个 TS 文件中 1,043 个 <500B，1,596 个 <1KB。大量文件只含一个小类型/一个常量/一个 re-export。
- 一个类一个文件、字段一个类型文件，靠相对路径 `../../contracts/ports/...` 连接，导致 import 路径长、导航跳转多；`docs/CONVERGENCE.md` 还把 `src.files`、`src.exportClasses` 等作为“只降不升”的体量目标，进一步激励“拆成小文件/小类”而不是提高内聚。
- 同时：117 个类 >300 行、71 个方法 >80 行（14 个 >120）；`TurnRunner.run` 146 行、`ConfigFactory.build` 150 行、`AgentStepAssembler.assemble` 146 行。功能并没有因文件小变简单，只是被切成了更多类型文件 + 更多静态方法。

**导致的情况**

- 新人需要跨数十个小文件才能理解一个规格；更改一个类型常要改文件名、路径、导出桶、测试导入、预算，产生与业务无关的变更和 review 噪声。
- 版本库里的 import 路径成为事实上的耦合；重构目录的代价远高于应有水平。
- “高函数复用率/逻辑通用率”被误读为“微文件/微类数量”，而实际复用的是机制的缺失（见第 6 节）。

**改进方向**

不要求所有文件变大、也不要所有类合并。原则：**一个文件承载一个内聚概念；一个类承载一句可说的职责**。领域模型/用例可以包含多个小值类型；纯工具不应被拆成必须 import 的 10 个微文件。`contracts` 只保留跨模块 API 的类型，将内部 DTO 下放回模块；新文件按领域文件夹组织。迁移时合并“只被同一模块、同一概念使用、常常一起修改”的微文件；不要为数量指标而合并。

---

### P1-2　公开面泄漏：顶层 60 个符号不代表系统只有 60 个兼容义务

**事实与证据**

- `src/index.ts` 宣称 60/60 顶层稳定符号；但 `src/runtimePublic.ts` 有 **120 条 `export *`**，覆盖 core/context/config/plugin/evolution/autonomy/util/observability/...；`adaptersPublic.ts` 53 条 `export *`；`contracts/public.ts` 46 条 `export *`。`src.exportClasses` 预算 968 等于全仓所有导出类。
- `src/receipts.ts`、`src/adaptersPublic.ts`、`runtimePublic.ts` 里有大量具名导出，且很多只是把内部类再导出一遍；TS 的 `export *` 让每个内部新增名字自动进入包公共面。
- 文档声称 curated 语义子路径是“应用当前消费的内部模块的迁移目标”，而非稳定 SDK；但 package `exports` 对外发布了它们，也没有版本化/实验性标记。对消费者而言，这些路径就是 API。
- `Container` 是字符串 key 的 Service Locator，尽管有泛型 token 重载，公开 `get<T>(key: string): T` 仍是运行时断言；内部也用字符串；这和“构造注入、端口显式”背道而驰（`src/kernel/core/container.ts`）。

**导致的情况**

- 任何对内部类的合理重命名/拆分都可能破坏外部使用者；维护者被迫保留兼容 re-export、旧路径、旧 DTO，重构速度下降。
- 静态分析/IDE 的“公共类”数量巨大，实际没有清晰 SDK 边界；公开面治理只看顶层 60 是“测了一个角落”。
- 依赖方可以绕过端口直接 import 实现，进一步绕过可替换性，使真实使用面无法从声明中看出。

**改进方向**

- 把公共出口分成三层：**Stable SDK**（顶部少量入口）、**Extension SPI**（版本化端口/注册协议，显式稳定）、**Internal**（不进包 exports；允许跨小版本变化）。
- `runtimePublic.ts` 冻结新增并最终退役；停止对内部模块 `export *`。稳定入口全部改为显式具名导出；对当前 alpha 的 runtime/adapters 桶发出弃用说明，给一个明确的移除窗口并在消费者可用时检查。由于包还是 `0.1.0-alpha.65`，对从未承诺稳定的内部桶不应无限背兼容债；只保留已验证的宿主消费面。
- 将 `Container` 从内部装配路径移除，改用类型化模块贡献/构造函数。可保留 `Container` 仅作为第三方插件可选的、受控的扩展注册表，但禁止它承载内部核心服务。
- `api:check` 从“顶层数量 60”升级为**每个稳定入口的符号/签名摘要**；新增公共符号要经过显式批准和文档；内部 barrel 不再参与承诺。

---

### P1-3　主循环的“参数袋”与中央装配器：看似的收敛没有减少耦合

**事实与证据**

- `TurnRunnerOptions` 表面只有 6 项（执行器、记录器、策略、services、completion、steering，见 `turnRunnerOptions.ts` 15–27），但服务/完成对象内继续展开；预算里的 `core.turnWiringFields` 为 22，只约束顶层可见宽度。`TurnRunner` 有 17 个实例字段/协作者（`turnRunner.ts` 63–120）。
- `StepRunnerDeps`（`src/kernel/core/stepTypes/stepRunnerDeps.ts`，272 行）用 `Select-String` 数到 **57 个 `readonly` 字段**：模型、工具、审批、沙箱、记录器、会话 id、会话状态、压缩器、校准器、多种预算/证据/日志/策略/缓存/发现/升级/钩子/输出限额……绝大多数可选，契约注释多用“缺省不变/仅旧测试装配”。这不是“依赖注入”，这是把整张运行时功能表塞进一个接口。
- `AgentStepAssembler.buildStepRunner`（160–260+ 行）从 `deps.runtime`、`sections`、`turn` 拼出上述对象，多个 `...(x !== undefined ? { x } : {})` 条件 spread；注释说字段放错对象在编译期不可见（155–157、175）。这是“中心装配器+参数袋”而不是模块边界。
- `AgentStepAssembler.assemble` 146 行、`ConfigToolRegistry` 621 行/10 static/80 个 import、`Runtime.createRuntime` 135 行；`Agent` 674 行、`StepToolExecutor` 618 行，但都“刚好低于 700”。
- 设计上很多责任已经有部分拆分（`ToolResultPipeline`、`TurnCloser`、`AgentTurnFinalizer` 等），说明团队知道怎么拆；问题是拆分发生在一个仍无模块边界的大内核里，最终又靠中心装配器把它们连回去。

**导致的情况**

- 新增一个功能要穿过 10–20 个文件和若干中心类；测试要构造几十字段参数袋或 `as` 成部分类型。跨协作方的依赖关系被可选字段掩盖，默认分支组合爆炸（文档自己说“回合行为是它们的笛卡尔积”）。
- 代码看起来“按组收拢”了字段，指标也变绿，但耦合和认知负担没有下降，只是换了一层嵌套。`core.turnWiringFields` 这类指标可被结构重命名规避。
- 中心装配器的条件 spread 让“漏传”不报错；配置 P0-2 与装配 P1-3 是同一个根因的两面。

**改进方向**

见第 9 节阶段 4：按用例/生命周期真正拆开协作者，每个只拿自己需要的几个端口；删除泛化的 `StepRunnerDeps` 大袋子；装配由模块贡献自动产生 typed deps，不再由中心手工 spread。度量改为“一个用例直接协作者数/构造参数可见性/跨模块 import 数”，而不是可以嵌套隐藏的顶层字段数。

---

### P1-4　测试与门禁的形状：强，但会惩罚正确的结构重构

**事实与证据**

- 1,067 测试文件、约 7,587 个 `test/it` 调用；`tests/coverage` 有 467 文件（43.8%），并按 wave2…wave9/final 分层，明显是补覆盖活动产物；`tests/unit` 517、`tests/contract` 55、`tests/integration` 8、`tests/property` 20。
- 全局覆盖 99% 行/语句、98% 分支、99% 函数；`tests.v8Ignores` 预算 411。覆盖确实高，但测试多以内部类/静态方法为单位，大量构造完整 `StepRunnerDeps`、依赖内部常量/文件路径。结构迁移会迫使大量测试机械修改，破坏“安全网”带来的速度优势。
- `god:check` 只比较全局最大类行数/方法数/最长方法，不按类/模块设基线；只要没有类超过 700 行，放 10 个 690 行类也绿。代码当前 699/24/150 恰好顶到阈值，说明规则驱动了停在门槛，而非持续内聚。
- `style:check` 强制没有 `function`，却没禁止 398 个纯静态类把流程藏起来；它检查了语法，没有检查职责。`boundary:check` 大量的是文本/import 正则，`arch:check` 只到四层+文件环；无法识别“core import 具体安全实现”“protocols barrel 漏出内部”等子系统问题。
- DRIFT 预算 **20 项**里有 `src.files`、`src.lines`、`src.exportClasses`、`scripts.lines`、`docs.bytes` 等体量项，且 notes 仍允许反复上调并以叙事说明“旧值不可达”；这会激励拆小文件躲避、压注释/文档，而不是改善设计。文档中的数字已经出现不一致：`ARCHITECTURE.md` 第 38 行说总 128 字段、其中 56 个字段按 6 个语义分区提供只读视图，预算字段却为 132；`CONVERGENCE.md` 说 zod 单源但配置没有 zod。
- 另一方面，`tests.sourceText` 目标 0、错误裸抛目标 0、`config.envSites=1` 等是**好指标**，因为它测了具体风险/机制。应保留这类，而不是回到“行数/文件数”。

**导致的情况**

- 真正的重构（如给 core 注入端口、拆掉静态单例）要改几百个测试，成本被放大，团队倾向继续加字段而不是改边界。
- 99% 覆盖给人“几乎无风险”的错觉，但 `411` 个 v8 ignore + 测试与实现耦合意味着对*语义迁移*的保护远低于数字显示；且多数测试无法证明“模块可以独立替换”。
- 门禁本身成为产品：churn 高（预算文件 176 次触及）、审查负担大、维护者围绕指标优化。最终是“为了变快而加的规矩，开始让变慢”。

**改进方向**

- 保留并提升**行为/不变量**测试：配置解析往返、错误码/fail-closed、事件/回执顺序、并发取消、资源释放、协议 conformance；为每个稳定端口写消费者侧契约测试；让测试主要依赖模块公开 API，而不是静态内部方法。
- 将覆盖率分级：核心不变量/安全域保持严格地板；低风险 UI/文本/适配器不追求 99%；用变异门/关键路径 mutation 替代全源行覆盖；逐步清理 v8 ignore 清单，不再以新增豁免作为默认手段。
- 门禁改造见第 10 节：从“全局体量最大阈值”改为“模块矩阵/核心隔离/静态纯度/公共面/配置归属”这些与风险相关的 fitness functions；保留安全、并发、回执、协议等不可协商门禁。Gates must be fewer and harder to game, not simply fewer.

---

### P2-1　提前背上的兼容历史、别名和“过渡物”

- 项目 47 天、版本 `0.1.0-alpha.65`，却已出现大量“原路径继续导出”“保持既有公共 API 面不变”的 re-export 注释（`turnRunner.ts:35–38`、`agent.ts:68`、`runtime.ts:523–524` 等；在 src 中按“兼容/历史用法/旧路径/迁移目标”等关键词粗扫有 522 个命中，不能全算问题，但方向值得警惕）。
- `src/runtimePublic.ts` 的定位是“应用当前消费的 kernel 内部模块，作为深路径迁移目标”；它把迁移桶当成了长期 API。没有消费者清单/使用频率验证，也没有 removal gate。
- `ConfigKeyAliases`、`FileConfig` 旧扁平兼容、`Container` 字符串 key、静态 reset 等都属于过渡机制；它们可以暂时存在，但必须有明确所有者、删除条件/版本；不能默默变成永久能力。
- 代价：内部重构必须先问“是不是有人从 runtime barrel import 了它”；新贡献者面对多个“看起来都能用”的入口；迁移完成日永远不到。

**处理原则**：对未承诺稳定的内部入口做有期限的退役；只对已验证的宿主 API 承担 semver；过渡适配器必须在同一路线图中安排删除，不新增无期限别名 shim。对 `runtimePublic` 先标 experimental/deprecated、禁止新增 export，再迁移 examples/integration tests、最后移除；每一步都有测试/消费者证据。

---

### P2-2　治理/文档/注释形成了一个自我增生的第二系统

- 1005 commits / 47 天，说明功能速度很高；`docs/ARCHITECTURE.md` 被改 349 次、`CHANGELOG.md` 233 次、`convergence-budget.json` 176 次、历史 `planCheck.mjs` 147 次（该脚本后来已清退，这里只作 churn 数据）、`WIRING.md` 105 次。高 churn 不必然是坏事，但结合“每次新增类/文件都要再加一条预算与台账”，说明维护的很大一部分在维持元数据，而非行为本身。
- 源码约 68k 行注释性内容（粗口径含 JSDoc/文档行），生产代码中大量“2026-xx-xx 审计 P1、曾经漏了、第九处、为什么又回来”的叙事；这些历史对理解有价值，但写在业务代码里会不断复制、过期，也偏离“短 ADR 记录**决策**、代码注释记录**不变量/为何**”的分工。
- 初审时文档出现滞后：字段数 128 vs 132、zod 单源声明当时尚未落地；旧 `docs/ROADMAP.md` 在历史中被改 184 次后当前 docs 目录已无该文件（Git 历史有、工作树无）。这不是说文档无用，而是**同一事实被多个手写位置重复**就一定会漂移。文档中应由代码生成的数字/图/API 表，应生成而不是手写。

**处理原则**：保留 ADR（架构显著决定，1–2 页，状态/替换链）；生成配置表、依赖图、公开 API 报告；删除不再有效的 narrative 预算注释（转为决策记录 + 机检指标）；简短的“为什么/不变量”注释保留，修复历史细节进提交/CHANGELOG/ADR；不再为“增长”本身写解释。

---

## 4. 硬编码治理：先分清“可配置行为”和“协议常量”

> “禁硬编码”如果变成“任何字符串/数字都配置化”，会制造更坏的配置系统。必须按“是否随部署/租户/策略变化、是否安全/运维可调、是否需审计”分级。

### 4.1 四类值，四种归宿

| 类别 | 判据/例子 | 归宿 | 是否进统一配置 |
| ---- | -------- | ---- | -------------- |
| A. 部署/环境/秘密 | API 密钥、数据库 DSN、代理地址、租户策略、运行环境差异 | 环境变量/密钥管理，由启动层读取；密钥不进仓库/日志 | 是，作为外部输入覆盖层；解析后注入只读值 |
| B. 产品/运维可调策略 | 超时、重试、TTL、批大小、并发、轮询间隔、预算上限、开关档位 | 模块的 `ConfigSlice`：schema+默认值+范围/枚举校验+env 映射+文档 | 是，必须有一个所有者 |
| C. 协议/规格/领域不变量 | HTTP method/header 名、JSON 字段名、错误码、状态枚举、退出码、RFC 常数、算法标识 | 命名常量/字面量类型/枚举（优先 `as const` 或枚举类），集中在规格附近 | 否；不该让用户改坏协议 |
| D. 文案/展示 | 用户提示、报告模板 | 展示层/文案目录，不是领域默认值；不要混进 config defaults | 一般否；可本地化则单独资源 |

**关键规则**：只有“值可能因部署/调用方/策略变化而需要调整”才配置化；配置化必须带来可验证的 owner、默认值依据、校验和文档。魔法字面量应改成**命名常量**不等于一定要进配置文件；“命名常量”也必须有语义名而不是裸数字。

### 4.2 现状批判（对应 P0-2）

1. **默认值多源**：JSON、适配器常量、ConfigBuilder 私有常量、调用点 `??` 四处并存。用户想调一个重试/超时/批大小，需要猜它是从 `limits.json`、env、config 还是代码默认来的，并且优先级不统一。
2. **第二配置平面**：`RuntimeFlags` 虽然把键名、读取、默认集中在一个类，但该类的注释明确说“不进用户配置 schema”；它被 core/工具直接构造读取。这是“单一类不等于单一配置源”。`KernelEnv` 是 process.env 唯一直读点这个门禁是对的，但 `RuntimeFlags`/KernelEnv.current 仍绕过已解析配置——env 直读点少，不等于运行输入单一。
3. **手工接线面太宽**：132 个平铺可选字段 + 条件 spread。根因不是字段多，而是没有按 owner 自动组合/传递；所以漏传在类型上不可见。
4. **校验清单重复**：KNOWN_KEYS/NUMBER_FIELDS/ENUM_VALUES 与类型、validator 各自维护。声明一个字段需要同步修改多处，且只有部分有反向“每个声明必须有消费者”的测试。
5. **字面量粗筛高**：966 个 `??/||` 字面量兜底中很多是空串/0/协议值、文案，但确实包含超时、批大小、缓存 TTL、重试等 B 类值；需要机检辅助分类和分批迁移，不能靠人工全仓盲目替换。

### 4.3 目标配置模型

```text
程序参数/宿主注入 ─┐
attestkern.json ──┼─▶ ConfigComposer（启动一次，按模块 slices 组合）
环境变量/秘密 ────┘        │  - 未知键 fail-closed
                           │  - 类型/schema/范围/跨字段校验
                           │  - 默认值归模块
                           │  - env 仅在此映射，保留 provenance
                           ▼
              Frozen ModuleConfig slices（每模块只拿到自己的）
                           │
                           ▼
       Runtime/Session/Turn/Adapter 构造注入（不再读 env/ConfigFactory）
```

**`ConfigSlice<T>` 必须提供的唯一来源内容**（具体字段命名在 ADR 决定）：

| 内容 | 例子（仅示意） | 备注 |
| ---- | -------------- | ---- |
| slice id/owner | `tools.timeouts` | 每个字段只有一个模块所有者 |
| schema & 类型 | `modelRetryMaxAttempts: integer 1..10` | **已决定**：新 slice/迁入字段用仓库已依赖的 zod（已用于[模型访问切片](src/kernel/config/slices/modelAccessSlice.ts)）；内部 wire 继续 Shape，不再造第三套。zod 依赖放启动配置模块而非 foundation；同一字段过渡期只能有一个校验 owner。类型由 schema 推导，避免 `AttestConfig`/`FileConfig` 手写两份 |
| 默认值 | `maxAttempts=3`，依据写在定义处 | 不再散落 `DEFAULT_RETRY_POLICY`/调用点 |
| 外部覆盖映射 | file key、env 名、程序参数优先级 | env 只声明一次；核心不直接认识 env |
| 规范化 | trim、大小写、单位换算、空串语义 | 必须确定 `undefined/0/空串` 的区别；对安全项非法值不静默回落 |
| 文档/runtime 标签 | 描述、范围、是否敏感、是否可热更新 | `docs:config` 从 schema 生成；不手写重复表 |
| 消费者 | 哪个应用服务/工具读取 | 可由接线测试校验存在，防止“声明未接线” |

**必须坚持的语义：**

- 优先级统一并明确（**目标规则**：显式程序参数 > 配置文件 > env 覆盖 > 模块默认值；秘密只来自环境/密钥管理，不从配置文件读取）。与现行 `limits` 的 `配置>env>默认` 一致，但扩展到全部 B 类值，不再另建 env-only 平面。
- **fail-closed**：未知键、类型/枚举不对、范围越界启动即失败；安全相关值非法不得静默回落（尤其是关闭安全阀/降低隔离）。只对明确标注可回退的非安全项提供显式 fallback 并记录 provenance。
- **不写第二份 DTO**：`ResolvedConfig` 由 slices 的组合类型推导；内部模块接收 `Readonly<ToolsTimeoutsConfig>` 这样的窄类型，而非整个 132 字段对象。`AttestConfig`（外部输入形状）可以保留为输入类型，但不让“可选”贯穿到内部。
- **运行输入可解释**：启动时记录有效配置（脱敏）的摘要/来源，使回放/审计能解释行为；若配置允许运行时热更新，变更也必须是显式事件/策略快照更新，不能让后台 env 改变主循环。
- **大目录数据**：`defaults/providers.json`、`endpoints.json`、`limits.json` 等较大的独立数据表可以保留为随包数据，但必须有 schema 加载、校验、版本/来源，并通过 slice 或 owner 暴露；同一项的默认不能同时在 TypeScript 和 JSON 出现。文本目录若仍使用，应独立按展示资源治理，不混入配置默认。

### 4.4 如何落地而不“大爆炸”

1. **机器清点**：从 `AttestConfig`、`FileConfig`、`ResolvedConfig`、`ENV`、`RuntimeFlags`、`defaults/*.json` 导出字段/env/默认值候选到审查表（一次性工具，放 `.tmp`，不作为 runtime）。每条标为 A/B/C/D、owner 模块、现状来源、是否重复、删除/保留决定。以预算的 132 字段 + 98 env 为清单基准，逐项销账，不能只迁移“增量的新字段”。
2. **先选一条垂直链**：`limits` + `RuntimeLimits` + `modelRetry`/`modelCircuitBreaker` + `toolCallTimeout` 等已有默认/校验/装配逻辑，做成首个 `ConfigSlice` 及一个 `ConfigComposer`。这一条链必须同时穿过 factory、builder、AgentStepAssembler、消费端、docs/test，以此验证方案；不要同时动全部域。
3. **消灭手工透传**：组合根返回的 `ResolvedConfig` 由 slices 直接构成；各 StackAssembler 只接收它拥有的 typed slice + 外部端口。删除逐字段 spread。若需要迁移期兼容，可用只读的 legacy projection 适配未迁模块，但它只能从新解析对象派生，不拥有默认/校验/语义；设定删除阶段。
4. **收拢 env**：`KernelEnv` 保留为唯一 OS 环境读取边界（满足现有 envSites=1），但调用者只限 `ConfigComposer`/启动层。`RuntimeFlags` 改为启动层的一个 env→输入映射器或删除；`Agent`/`StepToolExecutor` 不再 `fromProcess()`。`RuntimeFlags` 的默认值进入对应 slice；环境名/默认值在测试里可注入。
5. **按类别清扫字面量**：先迁移超时/重试/TTL/批大小等 B 类；对 C 类加命名常量；对 D 类保持展示层；不要修改协议/错误码语义。为每一类建立 codemod/正则辅助清单，逐模块销账。连续数值如 `HOUR_MS` 可命名常量，只有可调策略才进 config。
6. **防回归**：加“每个配置键有 owner + consumer”的静态/测试；为每个 slice 写解析矩阵（default/文件/env/非法/未知/跨字段）；保留现有安全 fail-closed 测试；不再靠 `drift` 里的字段数作为质量证明。`ConfigFactory.build` 缩到只做组合委托，长期删除其逐字段拼装。

---

## 5. 静态函数治理：分类，而不是一刀切改成实例

### 5.1 判定表

| 类别 | 特征 | 允许静态？ | 本仓例子 | 目标 |
| ---- | ---- | ---------- | -------- | ---- |
| 值计算/纯规则 | 输入决定输出、无 I/O/时间/随机、无缓存，不依赖进程 | **允许**；也可作为值对象方法 | `Jcs`/`Canonical.stableStringify`、`Crc32`、shape 守卫、纯数学/格式化 | 保留，合并无意义微类；不要为了 OO 强行实例化 |
| 无状态纯校验/解析 | 给定 schema/值返回 verdict，不读文件 | **允许**静态组合子/纯 helper；编排校验的容器应是实例 | 单条 `ConfigFieldGuard` 纯判断可以留在值/schema；`ConfigValidation` 整体不是纯的（读 fs/20 个 validator） | 把纯规则归各 slice schema；删除整体静态门面 |
| 工厂/对象组装 | 只做依赖装配、返回图，不持有业务状态 | **仅限组合根**；可作为静态工厂但必须不读隐式 env/静态缓存，所有输入传入 | `ConfigFactory.build`、`Runtime.createRuntime` 的“装配”部分 | 迁成模块 install/composer；旧静态入口只作薄 facade；不把策略逻辑装进去 |
| 应用服务/工作流 | 跨步骤协调、I/O、网络、文件、时间、策略、生命周期、有缓存 | **禁止纯静态** → 实例 + 构造注入 + 显式生命周期 | `AuditPacks`、`Rfc3161Verifier` 的验证工作流、`ProjectInstructions`、`CorpusWalker` 等 | 改成服务实例；纯密码学/编码方法继续静态/值对象 |
| 可写全局注册表/缓存/测试 hook | 静态 mutable 字段、`reset()`、setter 覆盖 | **禁止**（除非是显式的进程级共享基础设施并由根持有/注入） | `ProjectInstructions.defaultReader`、`ModelRequestHash.slots`、`RepoMapEngineProvider.shared`、`RetryingModel.realDelay`、`LiveSessionRewindRegistry.scopes` | Runtime/Session 实例持有；共享缓存成为显式 pool；时间/读取器走端口 |
| “命名空间类” | 只因禁 `function` 把一组函数包成 class，没有领域职责 | 不鼓励；纯逻辑可按域归入值对象或私有箭头 helper | `ProjectInstructions` 自述“收拢原顶层函数…提供命名空间”；`Container.nameOf` 为规避规则 | 修改编码规则解释；不要把文件当模块、不要强制一文件一类 |

### 5.2 具体迁移 recipe（逐个类做，避免全仓重写）

1. **列依赖/副作用**：文件内 dynamic import/Node I/O、`Date.now`/`new Date`、随机、env、日志、文件、全局变量、静态字段、调用其他服务。用 AST+人工复核；60 个直接 I/O 的静态类只是下界。
2. **先分离纯核心**：把数学、canonical 序列化、SHA、ASN.1 解析、schema 判断等无依赖部分留在私有 `static` 或值对象；它们可做属性测试，不需要 mock。
3. **定义用例服务**：例如 `AuditPackVerifier` 实例接收 `ArtifactReader`（读文件/流）、`SignatureVerifier`、`Clock`、`TrustRootResolver` 等端口；`verify(pack): Verdict` 不含 `new` 具体 fs/crypto。`AuditPacks` 若要保留旧静态 API，仅是薄 facade：接收显式实例或从组合根传入，不能内部 `readFileSync`。
4. **保持行为**：把现有静态服务调用点作为 characterization tests，用真实样例验证迁移前后逐字段/逐顺序一致；安全/回执/压缩等域不能以“行为不变”为借口跳过原有判据。
5. **生命周期**：决定 owner（Runtime 级还是 Session 级），在 `close()`/取消/错误路径释放缓存与订阅。能关闭的资源须提供 `close`/`dispose` 契约；不要在对象销毁后仍可被静态引用。
6. **删除旧入口/静态字段**：没有旧调用点后删掉，不留无期限 shim。迁移期如必须兼容旧包入口，静态 facade 只负责委托，不能是第二份逻辑。
7. **加边界测试**：用 fake `Clock/Reader` 作确定性测试；并行两个 runtime 各自状态互不污染；不得依赖 `reset()` 或改静态字段完成测试。
8. **停止条件**：该类不再直接 import I/O、env、时间/随机实现、具体缓存；每个协作者在构造函数可见；静态部分为纯计算。不要追求“所有静态为零”。

### 5.3 优先清单（按收益/风险排序）

| 对象/文件 | 现状问题 | 目标形态 | 风险/注意 |
| --------- | -------- | -------- | -------- |
| `src/kernel/config/configError/configValidation.ts` | 699 行、静态、读 fs、20+ Validator 总调度 | 各模块 `ConfigSlice` + schema；删整体静态校验器；文件读取（skill 等）通过读取器端口 | 错误消息/错误码要保持；未知键/兼容键 fail-closed；可先在 P1 配好 slice 后再拆 |
| `src/kernel/config/configFactory.ts`、`configBuilder.ts` | 中央逐字段装配、150 行 build、30 import builder | 组合根按模块贡献构造；只读 typed slice；装饰器/装配归服务模块 | 需先建立端口与 module install；不要先改 core |
| `src/kernel/core/runtimeFlags.ts` + `agent.ts`/`stepToolExecutor.ts` | env-only 第二配置面；运行时读进程环境 | 启动时 env→配置输入；flags 变 slice 或由启动层注入 | 默认值/非法值语义（0=关闭、坏值处理）要逐一保留为测试；安全项不能改变 |
| `src/kernel/config/configToolRegistry.ts` | 80 import、621 行、静态“大工具表” | 工具包贡献/安装器；核心只收 `ToolPort` 贡献 | 工具启用顺序/overrides/内置策略需列契约测试；不要丢任何已用工具 |
| `src/kernel/core/agentStepAssembler.ts` + `stepTypes/stepRunnerDeps.ts` | 57 字段参数袋、条件 spread、中心装配 | 拆成每个协作者自己的 deps 对象/端口；安装器构造；删大参数袋 | 最大行为面，放阶段 4；先对每个分支建 characterization 测试 |
| `src/kernel/context/projectInstructions.ts` | 静态 `defaultReader`、fs、缓存清理 | `ProjectInstructionsLoader` 实例 + 注入 `InstructionReader`/limit/cache；纯路径/格式函数保留 | 读真实文件的安全/大小上限/符号链接遏制必须保留；不能为了 DI 削弱 WorkspaceGuard |
| `src/kernel/core/modelRequestHash.ts` | 静态 `slots` LRU 跨会话共享 | `ModelRequestFingerprint` 会话/Runtime 实例（或按需无缓存纯 hash），注入 `HashFactory`；`Canonical` 纯函数归 foundation | 哈希输出逐字节必须不变；增量缓存失效条件需保留并测试 |
| `src/kernel/context/repoMap/repoMapEngineProvider.ts` | 进程级隐式单例、静态 reset | `RepoMapEnginePool` 显式注入；若为性能必须进程共享，由组合根唯一创建、引用计数/close，测试用隔离 pool | 8.6s 索引缓存的收益可接受，不能直接删缓存；要明确跨 Runtime 一致性/失效条件 |
| `src/kernel/receipts/auditPack/auditPacks.ts`、`anchors/rfc3161Verifier.ts`、`auditBundle/auditBundles.ts` | 静态验证工作流、fs、长方法 | `AuditPackVerifier`/`Rfc3161Verifier` 实例 + 注入 reader/clock/trust root/signature verifier；纯 ASN.1/哈希/编码保留 | 安全、密码学、可复现回执不可回归；持久化格式不变；需逐条 conformance/负例测试 |
| `src/kernel/core/container.ts`/`composition/serviceKeys.ts` | 字符串 key 服务定位器；内部 get 隐藏依赖 | Runtime 用显式类型字段/模块贡献；第三方 SPI 才用显式 token + 类型化注册表 | 插件兼容期要留 external API；不要让内部路径继续用 string get |
| `src/kernel/adapters/model/retryingModel.ts` 静态 `realDelay` | 测试用全局注入 | 构造注入 `Delay`/`Clock`；生产默认由基础时间适配器提供 | 重试时序/jitter 规则不可变；避免引入真实 sleep 的行为差异 |
| `src/kernel/core/liveSessionRewindRegistry.ts` | `WeakMap` 单例 | 每 Runtime/Session registry；注入/显式作用域 | 回滚行为/会话隔离要测；不要靠 reset |

注意：`ModelRequestHash` 的 `slots` 目前只保留最近 4 条，跨会话按对象身份分槽，未必有实际污染 bug；仍应迁移为显式 owner，因为它违反“状态跟最外层复用处走”的设计原则并让测试隔离依赖全局。`RepoMapEngineProvider` 的注释说明共享有明确性能理由——这类应作为**被批准的进程级共享资源**，不是直接判死。

---

## 6. 降低冗余、提高复用：复用“机制”，不要复用“偶然的字面相似”

### 6.1 当前的重复是什么

用方法体 token 严格克隆口径（≥25 tokens、不同文件）只找到 26 组、4 组出现 ≥3 次；多数是短小形状判断/哈希/解析，复制粘贴不是主要问题。**真正的重复是“同一项设计决定由多处手工维护”**：

- 一项配置：类型、文件 schema、`KNOWN_KEYS`、`NUMBER_FIELDS`、Validator、默认值、装配、文档（8 处）——每次新增字段都要同步；
- 一个 provider：枚举、验证枚举、端点默认、适配器注册表、工厂分支/表、文档；
- 一个工具：名称、schema/风险级别、注册、启用、结果处理、UI 文本、安全策略；
- 一个回合能力：策略字段、组装字段、依赖字段、条件 spread、预算注释；
- 安全/回执/协议的校验规则在多个入口用相似但不完全相同的逻辑（`strict clone` 低不代表近义重复为零）。

所以“复用率”目标不应是到处合并代码，而是**让每项决定只有一个所有者，别处通过接口/描述消费**。

### 6.2 应该抽取/保留复用的共享内核

| 共享内核 | 复用什么 | 不合并什么 | 落点 |
| -------- | -------- | ---------- | ---- |
| 配置组合器 | schema/default/env 映射/校验/文档机制；跨模块统一 | 各模块的字段语义/默认值/校验规则仍由 owner 定义 | 模块 `config/` slices + 启动层 `ConfigComposer`（不放进无依赖的 foundation；zod 由启动配置层使用） |
| 校验与错误模型 | `Shape`/schema 组合子、`AttestError`、问题码、fail-closed 分层 | 各域自己的跨字段/安全规则；不要用通用 `any` 校验替代 | contracts/foundation + 各 slice |
| 模型传输流水线 | 认证头/HTTP 错误分类/超时取消/重试/熔断/计费/SSE 帧解析等协议无关机制；已有 `SseParser`/`RetryingModel`/`CircuitBreakingModel`/`BudgetedModel` 是正例 | 不同厂商的请求/响应/工具调用/推理字段映射（保持 codec 独立） | model-access |
| 工具执行与结果管线 | 审批/沙箱/计划/监督 → 调度 → 执行 → 配对/打码/外溢/事件（已有 `StepToolExecutor` 协作者） | 每个工具自己的业务逻辑；不要让 core import 具体工具 | runtime-core + tools 贡献 |
| 持久化/序列化/哈希 | canonical JSON、JCS、atomic file writer、内容寻址/哈希链等；纯算法和 I/O 分层 | 各审计/协议格式自己的版本/字段 | foundation 纯算法 + adapters I/O |
| 验证工作流 | 共享“读取工件→选择 verifier→收集 verdict→报告问题码”的流程端口 | 各密码学/规范验证器规则（独立类，可单测） | audit-receipts + 各 verifier |
| 装配与扩展 | `KernelModule`/贡献/依赖校验/typed context/factory 模板 | 业务模块自己的构造细节 | composition/foundation |

**规则调整建议**：现行“同类逻辑第二份即抽共享”正确但太机械。建议：
- 涉及安全/一致性/回执/预算的关键不变量，第二份就禁止并抽共享/合同；
- 其他逻辑，**第二次先评估是否语义相同**；仅外表相似不要硬抽。抽象需至少一个真实第二个变体或明确的替换边界；否则先保留，记录候选。
- 共享放在**稳定、纯、可测试的最小面**（如 pure canonical、shape），不要把“工具函数”堆成一个 `Utils` 大礼包；避免深层 util → 领域反向依赖。现有 `logger/errorMessage/toolNames` 高扇入说明基础层稳定重要，也意味着改它们影响全局，需更高测试门槛/小 API。

### 6.3 具体复用重构项

1. **配置校验/文档**：20+ 段 Validator 统一为 schema slice 的组合；删除 `KNOWN_KEYS`/`NUMBER_FIELDS`/部分 `ENUM_VALUES` 手写重复；类型从 schema 推导；文档自动生成。这样一项字段从 8 处改 1 处。允许模块保留自己的 `refine`/跨字段检查（因为语义属于该域），但通过统一契约注册。
2. **Model access**：保留 codec 独立；把 HTTP/重试/取消/计费留在共享装饰器/客户端；`ModelAdapterRegistry` 的表机制是对的，搬到模块贡献、去掉全局默认单例和中心枚举同步。不是把 openai/anthropic/llama/gemini 四份协议类合成一个巨大 if/switch。
3. **Provider/endpoint/price 数据**：统一一份有 schema 的数据/描述；不要同时在 id 清单、配置枚举、默认表、工厂分支各写一次。保留 `defaults/` 中的不可变大目录或迁进模块生成的数据，二选一，有生成/校验。
4. **工具注册**：用声明式 `ToolContribution` 代替 80 import 的中心表；工具包拥有自己的配置/依赖/风险描述；权限裁决使用 central gate，但工具不重复实现。内置工具表从“代码节点表”变成“模块贡献清单”。
5. **审计/验证**：提取 `Verifier` 接口与 `VerificationReport` 值对象/问题码；`AuditPacks`、`AuditBundles`、RFC3161、Conformal AAT 的读取/调度/报告共享，密码学解析各自保留。这会减少 `AuditPacks`/`AuditBundles` 等高重复验证编排，而不是吞掉各自规范细节。
6. **重试/时钟**：所有 `setTimeout`/time/random 调用走注入的时间适配器；`RetryingModel` 等装饰器共用策略对象；为立即模式/假时钟提供同一个测试适配器，不再改静态 `realDelay`。
7. **文本/文案**：展示文案归表现层/资源；不要把 incident 故事与默认值混在“texts JSON”与 TS 两套。若现状 `KernelTexts.get` 已退役，请清除遗留入口/文档，而不是留下第二套。

### 6.4 如何量化“复用率/通用率”而不造数字游戏

不要以“函数被调用几次/静态方法占比/文件数”作为架构目标。可行的可观测指标：

- **决定单一所有权**：每个配置项/错误码/协议版本/工具 id 在仓库中的定义点数（应为 1；由 schema/注册表生成），每次变更需要改的文件数/PR diff 范围。
- **扩展变更面**：三个扩展演练（provider/tool/protocol）修改 `runtime-core` 的文件数（目标 0）、修改中心配置/注册表（目标 0）、新增的公开导出数（尽量 0）、新增测试通过率。
- **契约测试覆盖**：每个模块公开端口有消费者契约/负例测试；不变量测试计数，不用行覆盖代替。
- **复用有效性**：共享组件至少有 2 个真实消费者的数量 vs 单实现端口/额外抽象数；每个共享抽象的改变是否导致跨模块大量回归（高扇入模块变更需要更强审查）。
- **重复决策**：手工清单数量（ENUM/KEYS/Validator/默认表）应趋零；近义克隆只有在语义相同时才处理。不要为“复用率”合并不同协议 codec。

---

## 7. 为什么“先稳定边界，再优化速度”

“又快又稳定”必须是两个可分别验证的目标：

- **快**：功能交付时改的文件少、需要的中间层少、测试可局部运行、无需改 core；运行时冷启动/每回合开销不因解耦上升。不能靠少写校验/删门禁换速度；那会以稳定为代价。
- **稳定**：不变量/失败语义/错误码/事件序/回执格式/安全默认不回归；状态隔离与资源生命周期清晰；配置/环境输入可解释；关键扩展有 conformance 与负例。不能靠把一切藏在静态工具类里求“稳定”。

目标架构的模块化是手段，不是终点。真正的验收是在真实功能 PR 上证明：新增一个模型/工具/协议只改其模块、不碰 core；配置改动只改 slice；静态服务无法绕过注入；公开 SDK 变化有意识且可审。若改完后只是多了新目录、新接口、新代理层，而扩展仍需改 core/中心工厂，那么这次重构失败。

---

## 8. A / B / C 三套方案

### 8.1 三套方案共同的底线

三套方案都不得改变以下行为契约：
- 事件 append-only、`tool_call`/`tool_result` 配对、压缩确定性、回执链线性和 canonical/签名字节；
- 审批/沙箱/能力/污点等安全裁决的同步、fail-closed 语义与错误码；
- 会话/回合/步的状态归属与取消、超时、资源释放语义；
- 现有稳定顶层 SDK 的已验证消费者契约；改变应经过明确版本/弃用流程；
- 当前 0 裸 throw/未知错误码、1 个 env 直读点等真实风险指标的约束精神（实现位置可换，安全水平不可降）。

任何“为了解耦”引入异步边界、进程边界、服务发现、缓存重试策略或可配置开关，都必须先证明不改变这些契约。

### 8.2 方案 A：原地稳态治理（low-risk stabilization）

**目标**：不改变现有四层目录和主要模块边界，先把最伤害日常维护的配置、静态隐藏依赖和门禁形状治好。

**范围**
1. 引入模块拥有的配置 slice，选 limits/重试/超时一条链打通；`ConfigFactory`/`ConfigBuilder` 改成组合委托；将 `RuntimeFlags` 的 env-only 行为纳入统一配置；清掉主要调用点字面量/默认重复。
2. 把少数最危险的不纯静态服务实例化：`ConfigValidation`（与 slice 同步）、`ProjectInstructions`、`ModelRequestHash` 的 slots、审计验证顶层流程；`Container` 在内部关键路径上改为显式依赖。
3. 升级门禁指标：加入配置单一来源/静态感知/核心不准 import 安全实现等检查（如果先不拆模块，至少用“虚拟模块清单”定义当前目录的允许边）；保留安全与协议 conformance。
4. 合并一部分无意义微类型文件，更新 AGENTS 的静态规则解释。

**不改**：不迁大目录，不把 kernel 按能力拆开，不重写 Agent/TurnRunner，不退役 runtimePublic 全部桶，不改变公共 SDK 结构。

**优点**：1–3 周就有可见收益；PR 可小步合并；对运行时行为风险最低；容易获得团队支持。  
**缺点**：`kernel/core` 仍直接依赖 config/security/receipts/context；子系统大环仍在；新功能仍容易在中心装配器加字段；终态只到“更好维护的同一团”，无法达到“新增能力不改 core”的扩展能力。  
**适用**：近期有强发布约束、只有 1–2 人可用、或先要止血。

**退出标准**：选中的配置链单源、没有运行时 env 直读、关键不纯静态入口有实例化替代、门禁能阻止回退。**A 是一个可以止步的较早出口**：只做到这里约 8–12 人周；若继续选择 B，A 的交付物直接复用、成本计入 B 总预算而非另加。若做完发现主循环还是每加一个能力都要改 6 个中心文件，A 按定义未解决根本问题，应进入 B，而不是继续加规则。

### 8.3 方案 B：边界可执行的模块化单体（bounded modular monolith）

**目标**：保留单进程/单部署单元，把内核按变化原因拆成有公开合同、可独立理解和替换的能力模块；让配置、依赖、公开面和测试都围绕模块边界收敛。**B 的总预算包含 A 的交付内容；二者不是要相加的两个项目，也不是两套实现。**

**范围**
1. A 的配置单源、静态服务实例化、门禁/测试改造；
2. 建立 `kernel-module` 契约、贡献描述、模块化组合根与 typed context；先抽取 `audit-receipts`、`model-access`、`protocols-host` 三个自然边界，再抽 `policy-safety`、`context-memory` 等；
3. 让 `runtime-core` 只依赖 foundation 和自身声明的端口；删除 core→config/security/receipts/context 等具体实现边；拆掉 `StepRunnerDeps` 大袋和中心装配器；
4. 稳定 SDK / extension SPI / internal 三层公开面，退役内部桶/别名；测试转向端口契约与工作流行为；门禁换成模块依赖矩阵/静态纯度/配置 owner 等 fitness functions；
5. 可选/重能力（浏览器、LSP、媒体、插件、eval）成为真正可选的模块贡献/入口，不增加 core 的 import 和冷启动负担。

**优点**：解决根因；扩展点真实可用；核心复杂度受控；为以后独立发布子能力（仍可单仓单包/多入口，不必微服务）留好边界；最容易让团队分工。  
**缺点**：需要搬目录/接口调整、跨团队协调，约 36–48 人周（含 A）；迁移期要为未切模块保留旧装配并维护对照测试（读路径可只读 shadow，写路径仍必须单写者）；若边界选错会退回“分布式模块化单体”；需要持续纪律和负责人。
**适用**：打算长期做平台内核、生态扩展和多人协作；当前项目已明显进入这一阶段。

### 8.4 方案 C：并行 v2 / 全内核绞杀重写（parallel v2 rewrite）

**目标**：新建一套“干净”的 v2 core + SDK，旧内核通过适配器/只读对照逐步退场。

**可能做法**
- 保留协议/审计密码学/工具适配器作为可复用资产，绕过旧装配重新写 core/session/turn/context/工具调度；
- 宿主经稳定 façade 选择 old/new；按会话/功能灰度；只对同一捕获输入的纯读取/验算/投影做 read-only shadow 比较；有副作用的写入永远保持一个 authoritative writer，不让 old/new 同时签发或执行；
- 旧内核只修安全、不加功能，直到退出。

**优点**：可以彻底摆脱旧接口/旧约束，概念上干净；适合现有核心语义已不可救药的情况。  
**缺点**：这个项目的复杂度恰恰在安全/回执/并发/取消/事件顺序，不在目录难看；重写要重新发现这些约束，风险极高。两套内核会长期并行：双份测试、双份安全补丁、数据/事件兼容、性能/状态隔离、人员分心。该项目才 47 天、已有大量 characterization 测试和“未承诺稳定”的 alpha，完全可以通过渐进重构获得同样终态，不值得支付重写成本。  
**何时考虑**：只有出现不可兼容的事件/存储格式、运行时模型（如执行语义）根本变化，或现有核心无法在合理成本内隔离时，才考虑对**某一个子域**做绞杀，不是全内核。

### 8.5 对比与综合选择

| 维度 | A 原地治理 | B 模块化单体 | C 并行重写 |
| ---- | ---------- | ------------ | ---------- |
| 首期收益时间 | 1–3 周 | 4–6 周（A 先行可 1–2 周） | 数月 |
| 解决配置/静态问题 | 大部分可 | 可彻底 | 可彻底 |
| 解决子系统环/core 依赖倒置 | 基本不能 | 能 | 能 |
| 扩展新增 provider/tool 不改 core | 不能保证 | 能 | 能 |
| 行为/安全回归风险 | 低 | 中（可切小步控制） | 高 |
| 长期维护成本 | 中 | 低 | 迁移期最高，终态可能低 |
| 估算投入 | 只止于 A：8–12 人周 | 到 B 终态：36–48 人周（已含 A 的产出） | 全内核 >45 人周，另加双维护与数据迁移 |
| 建议 | 作为第一步/止血 | **推荐终态** | 不推荐全量；局部借其方法 |

**推荐决策：选择 B 的终态，按 A 的小步/早收益节奏交付，仅在有界模块迁移上借 C 的只读对照/绞杀技术。A 不是另一笔要加上的预算。**

具体说：
- 用“Clean baseline → 配置链试点 → 静态实例化 → 三个模块边界 → core 收口 → SDK/门禁/测试收尾”的路线（第 9 节）；
- 每个模块迁移时使用绞杀式共存：旧实现继续工作，新实现经同一公开端口在组合根选择，最后删旧；**纯读取/校验/投影**可在同一已捕获输入上做只读 shadow 对比（双算不双写）；**签发、append、事件、计量、工具/OS/网络等有副作用**在同一时刻只允许一个 authoritative writer，原子切换后停旧；失败 fail-closed，借助既有回执/日志/恢复机制处理，绝不自动让第二个 writer 接管。不做全内核重写；
- 任何阶段不做“先大搬家、以后再清依赖”的赌博。带过去的依赖会在新目录里固化。

---

## 9. 综合最优方案：分阶段、可回滚的实施计划

### 9.1 前置假设与工作约定

- **复核时状态（2026-12-19 文档复核）：**主分支工作树已干净；原审计中的未提交改动已进入后续提交（如 `c11f16a1`），审计报告与项目代码标准也已提交（`65e1542f`、`7a1600de`）；在这些提交的树上完整 `npm run verify` 已通过。若之后又出现未提交改动，先由现状负责人提交、备份或隔离；**执行重构必须从选定并重测过的干净基线开始**。本文原始统计仅作历史判断，不可直接当实施前实时基线。
- 采用 trunk/小 PR：每个工作包一个 conventional commit/PR（遵守仓库的提交纪律），每个 PR 只改变一个边界或一条垂直链；不做“全仓改名”+“行为变化”+“配置迁移”混在一起的大 diff。
- 每个阶段有“退出开关”：如果 characterization 测试不一致、安全负例失败、性能回退超出约定，停止进入下一阶段并回滚该切片，不继续叠加抽象。
- 时间估算以 3 名 TS 工程师并行、架构负责人部分投入为假设，仅用于排优先级，不是承诺。阶段可部分并行，但**阶段 1 的配置 schema 先于大规模静态/模块迁移**，阶段 0 必须最先。能力模块与 core 隔离在阶段 3–4 完成前，阶段 1–2 的任何改动都不得新增 core→具体实现的依赖。

### 9.2 阶段 0：基线、决定与边界清单（约 1 周 / 2 人周）

**目标**：把一个高速变化的仓库变成可对照的实验场；先写决定，不写重构代码。

任务：
1. **重基与冻结基线**：复核时已经在干净树跑过完整 `npm run verify`（原审计当时只跑了四项静态门禁）；执行前在选定基线再跑一次并保存尾部、耗时、失败/跳过，记录 `npm test`/coverage 的耗时、测试总数、冷启动与 `bench:cold`/`bench:behavior` 的真实基线。后续若有改动/合并先解决冲突再测。所有性能阈值从这次实测出发，不在本报告里拍脑袋定数字。
2. **写 4–6 个短 ADR**（建议新目录 `docs/adr/`，一页两页，含 Context/Decision/Status/Consequences）：
   - ADR-001：能力模块清单、允许依赖矩阵、`runtime-core` 只依赖端口；ADR 记录为什么不在这一阶段拆微服务。
   - ADR-002：配置单一来源：模块拥有 slice；**已选定**对外 slice 用已有 zod（已用于迁入字段，Shape 留内部 wire），zod/启动配置层不能放进只依赖自己的 foundation；优先级/秘密/fail-closed、单字段单校验 owner、原 `AttestConfig` 输入类型迁移与过渡期例外。
   - ADR-003：静态规则与项目标准：纯计算允许；静态服务禁止；状态生命周期归属；已在 `7a1600de` 发布的 `.agents/skills/coding-style/SKILL.md`/`AGENTS.md` 修订取代“禁 function/一文件一类/第二份即抽”的机械表述；本 ADR 补记迁移影响与后续例外，不重复另立一套规则。
   - ADR-004：公开 API 三层与 `runtimePublic` 退役策略、过渡适配器删除条件。
   - ADR-005：门禁/测试方向：哪些体量指标退役/降级，哪些风险 fitness functions 取代；性能/覆盖率验收口径。
   - 可选 ADR-006：事件/审计/策略端口边界，明确同步语义和不允许的改变。
3. **做“模块清单”但不搬文件**：先按 `foundation / runtime-core / model-access / tools / context-memory / policy-safety / audit-receipts / persistence / extensions-autonomy / protocols-host / evaluation-ops` 建清单，给现有目录/文件一个**临时归属**与 owner。定义允许的跨模块边和例外基线（当前违规是“债务清单”，不是永久许可）。
4. **固定首批度量**：使用一个一次性审计工具/小脚本生成：每个模块的跨模块边、`runtime-core` 具体依赖、不纯静态类清单、静态 mutable 字段清单、配置字段 owner/consumer 表；放 `.tmp`/报告，不先增加 20 个 gate。
5. **建立变更护栏（小幅）**：从本阶段起，新 PR 禁止新增 `src/runtimePublic.ts` 的 wildcard、新配置字段没有 slice owner/consumer、core 新增对外部实现 import、新的非纯静态服务；先靠 review + 已有检查，等迁移到相应模块后再由机检强制。禁止把新规则写成新的“数量预算”。
6. **给结构性体量预算一条合法过渡规则**：现有 `src.files` 等预算零余量（复核时 `src.files` 2954/2954、`src.exportClasses` 968/968、`src.lines` 201556/201560），阶段 1 又必须新增 slice/compose 文件，故“完全不新增任何预算”与实施不可能同时成立。阶段 0 用 ADR 明确：`config.envSites`、`config.bareReads`、`errors.bareThrows`、`errors.unknownSites`、`tests.sourceText` 等安全/风险指标不得上调；仅对 `src.files/lines/exportClasses/docs.bytes` 等结构体量指标设置**一次性、有 owner、有到期阶段、须记录旧值为何不可达的迁移额度**，并优先同 PR 删除/合并旧文件做到净零；禁止 `drift:update` 自动提额或借额度夹带业务新增。阶段 5 退役这些体量指标时一并删除额度。

**退出标准（M0）**：干净基线 `verify` 结果可复现并归档；ADR 通过；模块清单和例外基线存在；代表性扩展/性能/测试基线可比较。没有它，后面所有“优化有效”都是无法证明的叙事。

---

### 9.3 阶段 1：配置单一来源，先打通一条垂直链（约 4 周 / 5 人周）

**目标**：让一个模块能只凭自己的 schema 描述配置，组合根自动生成/注入，运行时不再猜环境与默认；其他模块先继续跑旧路径，形成可对比迁移。

#### 步骤

1. **建立配置契约的最小骨架**（建议新路径，最终命名以 ADR 为准；当前尚不存在）：
   - `src/kernel/config/slices/configSlice.ts`：`ConfigSlice`/schema/默认值/env 映射/文档描述的契约与组合器。**放启动配置层（可使用已依赖的 zod），不放 foundation**：foundation 保持只依赖纯自身/无第三方，避免“foundation 只依赖自己”和“schema 用 zod”冲突。
   - `src/kernel/composition/configComposer.ts`：启动层接收程序参数、文件内容、env 快照，按 slice 组合、校验并冻结；唯一可接触 `KernelEnv`/文件读取的地方。新 slice 用 zod，`z.infer` 导出类型；内部 wire shape 继续用 Shape，不再发明第三套。
   - `src/kernel/composition/moduleManifest.ts`（或同类）：模块 id/依赖/配置 slice/安装器登记。先只放配置与端口描述，不要求所有模块立刻迁。
2. **建立字段总账**：用一次性脚本/人工审查，对现有 132 字段 + 相关 env（预算口径 98）建立表：
   `旧字段 → 所属模块 → A/B/C/D 分类 → 是否删除/重命名 → 原默认与来源 → 迁移后 slice key → 消费点 → 测试`。无主的字段先确认删除或归 owner；每个保留字段必须有真实消费者（不仅是“透传后又有下一层透传”）。
3. **选垂直链并迁移**：建议第一链包含：
   - `defaults/limits.json` + `RuntimeLimits` 的 http/browser/tools/media/... 超时/并发，以及 `toolCallTimeoutMs`；
   - 模型重试 `maxAttempts/baseDelayMs/maxDelayMs/jitter`、熔断阈值/openMs、模型预算/路由相关已解析项；
   - `RuntimeFlags` 中 loopMaxMs/loopSoftMs、skillBudgetChars、maxOutputTokens 等影响运行策略的 env-only 旋钮（先列清每个语义：0=关闭、未配置、非法值分别是什么）。
   迁移后的 slice 需包含 schema、默认值、范围/枚举校验、env 名/映射、文件键、文档描述、consumer；模块从 slice 读，不再从 `partial.modelRetryMaxAttempts ?? DEFAULT_RETRY...` 等散点读。
   **注意**：不要在这一步重组模型/工具适配器本身；只需把他们消费的配置来源换掉。
4. **重写组合路径并定义部分迁移的单一快照**：新的 `ConfigComposer` 产出按模块分组的冻结 `ConfigSnapshot`。`ConfigFactory.build` 改成薄委托/或由 AttestKernel 组合根直接调用 composer；`ConfigBuilder`、`budgetModelAssembler`、`toolStackAssembler` 等先消费新 slice（或 legacy projection），逐字段拼接的 `build` 主体删除。**每个字段任何时刻只能有一个解析 owner**：已迁字段由 slice 解析；尚未迁的字段仍由旧解析器/旧 codec 在启动层解析一次，生成无默认、无校验、无 env 读取的只读 legacy projection 供旧模块读取；旧模块不得在运行时再读 env/再解析，也不得自行保留第二套默认。`ResolvedConfig extends AttestConfig` 的“可选透传类型”改为由 slice 组成的已解析类型；内部消费方参数用窄类型，不传大对象。回滚指 revert 提交/回退部署版本；如需运行时开关必须保留两套完整启动路径并分别测试，安全字段不得运行时双解析。
5. **消灭运行时 env**：`Agent`、`StepToolExecutor` 等删除 `RuntimeFlags.fromProcess()`；`KernelEnv.current()` 的调用只允许在启动层/composer 和真正需要传给子进程的环境表构建处（子进程 env 是外部接口，不应误清除）。旧 `RuntimeFlags` 可短期保留为“启动输入的解析助手”，但不作为运行时的第二次读取；待所有字段迁移后删。
6. **拆 `ConfigValidation` 与 `ConfigFieldGuard`**：随 slice 逐个迁移其对应校验（例如 limits 由 limits slice 负责），统一失败错误码/消息；跨字段约束（档位不得弱于基础、SSRF 关系、provider 覆盖）作为该 slice 的 refine/cross-field；删除对应手写清单：`KNOWN_KEYS` 由组合 schema 的 strict object 代替；`NUMBER_FIELDS`、枚举表从 schema 生成或删除；`ConfigKeyAliases` 只作为一次性 legacy codec（调用旧键映射→新键，带弃用告警，记录删除版本/日期）。禁止无限保留别名。
7. **让文档/测试成为 schema 的影子**：
   - 生成每个 slice 的配置表（已有 `docs:config` 的目标，但要从真实 schema 来）；`docs/API.md`/`OPERATIONS.md` 中重复字段清单只链接生成物。
   - 每个 slice 至少测试：缺省、合法覆盖、非法类型/范围、未知键、env 非法/为空/0 的特殊语义、跨字段冲突、秘密不落日志/错误文案、默认与旧行为等价；对安全项验证 fail-closed。
   - 加入“每个配置键有 consumer”的机检（静态可查时查不到动态消费的，用人工白名单+理由登记，禁止静默忽略）。
8. **分批清扫 B 类字面量**：先按上面迁移的链删除重复的默认/超时/重试字面量；后续以每个模块迁入 slice 时顺手清同类。每次只把 B 类值放入 config；协议字段/错误码等改为已存在或新命名常量，不做全局正则替换。对 966/83 这些粗筛数逐项销账，不追“字面量为 0”。

#### 主要文件/影响面

- 必改：`src/kernel/config/configFactory.ts`、`configBuilder.ts`、`configSections.ts`、`configError/configValidation.ts`、`configError/configFieldGuard.ts`、`configFieldSpecs.ts`、`configError/configErrorValues.ts`、`configKeyAliases.ts`、`src/kernel/core/runtimeFlags.ts`、`src/contracts/ports/config/attestConfig.ts`、`resolvedConfig.ts`、`src/contracts/ports/config/fileConfig.ts` 及相关 `configFile.ts`/`configFileCodec.ts`、`src/kernel/autonomy/goalRunner.ts`/`adapters/model/retryingModel.ts`/`adapters/spill/fileSpill.ts` 等默认常量 owner 按归属迁移；`src/kernel/bootstrap/attestKernelAssembler.ts`、`config/corePortsAssembler.ts`、`budgetModelAssembler.ts`、`toolStackAssembler.ts`、`mediaStackAssembler.ts` 等装配器。
- 必核消费点：`src/kernel/core/agent.ts`、`agentCompactor.ts`、`agentStepAssembler.ts`、`agentTurnFinalizer.ts`、`stepRunner.ts`、`stepToolExecutor.ts`、`src/kernel/context/contextEngine.ts`、`adapters/model/*`、`adapters/tool/**`。迁移期间旧模块通过无默认、无校验、无 env 读取的只读投影读同一 ConfigSnapshot，不保留第二套默认/校验。

#### 验收（M1）

- 已迁移链的字段：**1 个配置定义点、1 个默认值、1 个解析结果**；旧默认/校验/字段清单无重复（只有 legacy codec 可能例外，且有删除任务）。
- `runtime-core` 的 `Agent`/`StepToolExecutor` 不再直接构造 `RuntimeFlags.fromProcess()`；迁移域的运行行为都由注入配置决定，进程 env 变化不再暗改主循环。
- 配置解析矩阵测试全绿；现有安全 fail-closed/错误码测试不改语义；生成文档与 schema 一致。
- 用一条兼容配置输入验证旧配置行为等价（默认路径）；`verify` 全绿，安全/风险预算不上调，结构性体量预算只可使用阶段 0 已登记的迁移额度或同 PR 净零；如果必须暂时保留旧 API，只做读投影委托，不能当第二逻辑源。
- 回归指标：配置热路径不变慢（见第 10 节基线），不引入运行时反射/全局服务定位。

---

### 9.4 阶段 2：不纯静态服务实例化，收回隐藏状态（约 3–5 周 / 6 人周，可与阶段 1 后段部分并行）

**目标**：把“伪工具类”里的 I/O、环境、时间、缓存、工作流变成显式服务；纯静态保留；让并行多 Runtime 与测试不再依赖全局 reset。

#### 顺序与文件

1. **先做与阶段 1 自然重叠的配置校验**：`ConfigValidation` 拆入 slice 校验（阶段 1 已做），删除 699 行静态总调度；`ConfigValidation.validateSkills` 等涉文件读取通过 `SkillManifestReader` 端口注入；`ConfigFieldGuard` 的纯规则移到 schema/值对象。`ConfigValidation` 不再 import `node:fs`。
2. **状态最明显的三个点**（按性价比）：
   - `ProjectInstructions` → `ProjectInstructionsLoader` 实例：构造注入 `InstructionReader`、maxBytes、WorkspaceGuard/FS facade、cache/clock；删除 `public static defaultReader`、静态缓存和 `clear...()` 测试后门。保留 `InstructionReader` 端口（已存在），在组合根构造真实文件 reader；boundedReader/路径安全/符号链接校验保持并移到实例/纯 helper。**默认缓存 owner 定为 Runtime 实例**，前置写明 key（路径+内容签名/时长）、失效与 close；阶段 0 测跨 Runtime 重复读取成本，只有实测证明收益高才升为显式共享池并保留独立 pool 测试。
   - `ModelRequestHash` → `ModelRequestFingerprint`（**默认归 Session 实例**，不再用跨会话的 Runtime/进程 static slots）：`of` 输出保持逐字节一致；若没有实测收益可直接无缓存纯函数（先对比性能）。`context/Canonical` 与 `receipts/Jcs` 里的两套纯序列化都归 foundation 的纯算法，core 不再分别从 context 与 receipts 取它们。
   - `RepoMapEngineProvider` → `RepoMapEnginePool`：由组合根创建并注入 context；若必须跨 Runtime 共享以保值昂贵索引，则 pool 是显式进程级基础设施（文档标注 lifespan、引用计数、close/eviction、失效条件），测试用独立 pool/独立 Runtime。删除 `static shared` 和仅测试用的 `reset`；`retain` 语义显式化。保留缓存，不做出“去掉缓存导致启动慢 8.6s”的倒退。
3. **审计/验证服务**：优先把 `AuditPacks`/`AuditBundles`/`Rfc3161Verifier` 的**验证工作流**实例化，密码学 DER/ASN.1/哈希/JCS 纯算法保留（可以仍是静态纯类/值对象）。注入 `ArtifactReader`、`Clock`、`TrustRootResolver`、`SignatureVerifier`；先建现有落盘/签名 fixture 的 characterization（正例、篡改、缺字段、过期、锚定失败），再迁移。旧 static API 如必须保留，只作薄委托，委托方法不得含 I/O 或构建逻辑。
4. **环境/时间的其他全局入口**：
   - `RetryingModel.realDelay` → 构造注入 `DelayScheduler`/`Clock`；生产由 adapter 提供 `setTimeout` 的实现，测试用确定调度器；重试/退避/jitter 算法不变。
   - `LiveSessionRewindRegistry.scopes` → 每 Runtime/Session 显式 registry；如保留作用域弱引用，持有者/释放者明确。
   - `Agent` 的 `environment = {...KernelEnv.current()}` 与 core 里其它 `KernelEnv` 使用：需要 env 的接口改成参数/端口或启动时配置，不再在 core 内冻结环境。
   - `Container`：内部路径去掉 string `get`，改为构造函数/typed module context；`Container` 本身保留为可选的第三方扩展入口时也需显式 token，不承载内建服务的隐式查找。
5. **把 60/36 的候选逐个分类**：启动安装器、平台适配器（真正必须用 fs/net）等列为允许项（由组合根/模块 adapter 持有）；验证器/上下文/配置等归服务实例。不是把 60 个都机械套模板：每个类按 5.2 的 8 步判定，先纯化再实例化。允许清单要写理由与 owner，不再用增长的行数/文件计数，而是不允许新增未登记 I/O 静态服务。
6. **清理泛滥的静态方法，保留必要用法（2026-12-21 追加，进行中）**。按 [ADR-003](docs/adr/ADR-003-static-rules-and-state-ownership.md) 和 §5.1 逐个方法判断。除现有清单外，也检查同时有实例方法和静态方法的类，沿调用链找出间接读写文件、读取环境或共享状态的地方。
   - **首批已实施**。语料遍历、目录项筛选、内容哈希读取和索引构建改为实例方法。每个 `CorpusIndexCache` 将同一遍历器交给索引工厂和文件监听器，每次遍历独立记账。移除 `ContextEngine.walk` 和 `walkAsync` 两个内部转发入口，保留文件类型判断、结果投影和签名计算等纯方法。回归用例见 [遍历等价与隔离](tests/unit/corpusWalkerEquivalence.test.ts) 和 [索引及变更检测](tests/unit/corpusIndexAsync.test.ts)。
   - **第二批已实施**。删除 `CorpusIndexFactory.ttlMs`，启动层用 `repoMapCache` 切片解析环境值。每个运行实例持有自己的间隔，共用索引时将间隔传给前台读取和后台复核。保留显式值优先、零值、非负小数和非法值回退行为。见 [缓存配置](docs/API.md) 与 [运行实例隔离测试](tests/unit/compositionDisposeRepoMap.test.ts)。
   - **缓存生命周期修复**。复现并修复清理后旧任务重新填入索引的问题。`clear(root)` 只撤销对应工作区的待执行任务，`clear()` 与 `dispose()` 撤销全部待执行任务。已开始的异步构建完成后丢弃过期结果，不影响同一工作区的新请求。见 [清理与并发回归](tests/unit/corpusIndexCacheClear.test.ts)。
   - **第三批已实施**。`SkillMdDiscovery` 和 `SkillStackAssembler` 按配置实例装配。文件读取可注入，工作区技能发现和延迟加载沿用同一目录范围。保留显式授权、同名优先级和坏文件跳过规则。见 [目录隔离](tests/coverage/core/skillMdDiscovery.coverage.test.ts) 和 [启动授权](tests/coverage/final2/config/attestkern-200d-config.test.ts)。
   - **归回原有职责**。只操作某个对象数据的方法优先放回该对象。仅供本文件使用的无状态纯逻辑可用私有箭头函数。移除只为凑成工具类而存在的静态包装，先核对调用方和公开契约。
   - **保留必要静态方法**。例如 `Canonical.stableStringify` 和 `Jcs.serialize` 这类输出只取决于输入的纯算法，以及组合根中依赖全部显式传入的纯装配工厂。无需为它们创建空实例。

#### 验收（M2）

- 每批说明迁移、删除和保留静态方法的理由。用原有行为测试和并行实例测试验证结果一致、状态隔离。已登记的例外仍需复核，不能仅凭 `npm run impure:static:check` 通过或静态方法数量下降判定完成。
- 上述静态服务删除静态 I/O/可变字段；构造签名能看出依赖；测试不写静态字段/不调用 reset；两个并行 Runtime 各自状态互不影响。
- 60 个直接 Node I/O 静态类的清单中，非启动/非平台适配类清零；剩余每一项在 ADR/清单中有理由（如不可替代的平台探测）。
- 20 个静态可变字段：除了显式只读/纯缓存且经批准的共享基础设施，全部迁到实例；阶段结束时更新清单。**纯静态类不设清零目标**。
- 回执/事件/工具/配置安全的所有现有测试（含负例、property、mutation 相关）通过；`npm run verify` 全绿且无新增失败/豁免；性能不回归。

---

### 9.5 阶段 3：建立模块贡献与三个自然边界试点（约 6 周 / 10 人周）

**目标**：把“模块地图”从文档变成代码结构：先抽最自然、接口最清楚的三个模块，证明 `runtime-core` 可以只通过端口运行；不是一口气搬空 2,955 个文件。

#### 步骤 3.1：模块契约与组合根骨架

- 新增/整理 `foundation` 中的模块描述、贡献描述、typed `ModuleContext`（纯契约，具体命名/文件由 ADR 定，当前尚不存在）；组合根实现清单校验和按依赖安装。贡献用**具名强类型字段**或泛型 `PortToken<T>`，不用 `ReadonlyMap<PortId, unknown>`/字符串 key；必需端口（尤其审计/策略/安全 sink）缺失、重复或错误 token 必须启动失败，并有负例测试。建议先只允许已有的 config/ports 贡献，不立刻支持热插拔。
- 组合根的公开入口 `AttestKernel.create` 行为不变；内部由现有 `AttestKernelAssembler` 过渡调用 `ModuleComposer`。`ConfigFactory`/`Runtime.createRuntime` 在迁移期保持为外部/旧测试可用的薄兼容入口，最终内部走模块组合。
- 清单是代码内静态数据（typed），不是 glob/装饰器自注册；错误在启动时 fail-closed。模块 id/重复/缺失依赖/配置未知键都有测试。

#### 步骤 3.2：第一个试点 `audit-receipts`

为什么先做它：回执/审计已有清晰不变量、强测试和自然“事件观察者/verifier”边界，风险比 policy 低；还暴露了 core 直接 import 审计和 JCS 的坏味道，适合先练手。

- 把纯 canonical/JCS/哈希类移入 `foundation`（若已复用可保留导出，但实现归 foundation，receipts 不再反向被 core 因纯算法依赖）。
- `runtime-core` 定义或复用一个小端口 `AuditSink`/`ReceiptObserver`（名称以 ADR 为准）供事件出口同步观察；core 只依赖端口，不 import `AuditRecorder`、`AuthorizationLedger`、`AuditPacks` 实现。组合根创建 receipt/audit 实现并接到事件出口；回执链的签发顺序、互斥队列、append-only 语义不变。必要同步 hook 保持同步，不能因为“观察者”改成 fire-and-forget。
- 把 `receipts/**` 的验证/工作流类按阶段 2 实例化；`AuditPackVerifier`/`Rfc3161Verifier` 作为模块服务注入；公开验证 API 由模块入口 explicit export，不出现在 core。
- 迁移 `core` 对这些类的 import，删除旧内部直连；旧 `.ts` 中为了 API 稳定保留的 re-export 在声明周期内逐步退役（见阶段 5），不新建别名。

#### 步骤 3.3：第二个试点 `model-access`

- 把 `adapters/model/**`、模型注册表、provider preset/endpoint/默认数据的所有权、重试/熔断/预算装饰器、模型配置 slice 收进 `model-access`，对外只暴露 `ModelPort`、provider 贡献描述、必要配置类型；core 只依赖 `ModelPort`。
- 把 `MODEL_ADAPTER_IDS`、`ConfigBuilder.buildRouterAdapter/buildRouter/decorateModel` 的表、provider validator 的重复枚举，收敛到模块的贡献清单和 schema；`ModelAdapterRegistry` 的表机制保留，去掉全局默认实例（由组合根安装注入）。
- 协议 codec 不改写、不合并差异；把 HTTP/SSE/取消/重试/计费留在共享机制，厂商特定请求/响应/usage/工具调用映射留在各自 codec。用存量模型单测/conformance 证明行为等价。
- 完成扩展演练 1：新增一个仅测试用的 provider codec，仅改 `model-access` 模块 + 注册一行 + 测试；确认 `runtime-core` 和 ConfigFactory 无改动。

#### 步骤 3.4：第三个试点 `protocols-host`

- 把 MCP 桥、A2A/AG-UI/ACP 入口、workbench 等协议/宿主适配移到模块边界；组合根注入 `HostFacade`/`AgentPort`/事件流端口；删除 `kernel/adapters/mcp -> protocols/mcp` 和 `protocols -> kernel/protocolsSupport.ts` 的长期特例。先用适配器在旧文件位置做薄转发，再移动；不要一次性搬完所有协议。
- 验证协议层不依赖 kernel 内部相对路径，conformance 仍对真实 server/client 跑；协议 schema/业务规则在协议模块内，策略/审批/工具仍走公共端口。

#### 后续边界

- 阶段 4/后续再做 `policy-safety`（需最谨慎：同步、fail-closed、不能通过端口调用链偷偷 fail-open）、`context-memory` 和 `persistence`。`tools`、`extensions-autonomy`、`evaluation-ops` 可按收益和团队负载再拆；不要为了模块图一次拆完。
- **每个模块的退出标准一致**：模块只通过 `api` 被 external 引用；核心模块依赖矩阵无违规；模块的 tests 可在不启动其他可选模块时运行；旧内部改动能删掉；有 owner；性能无回退；`verify` 全绿。未满足就不进入下一个高风险模块。

---

### 9.6 阶段 4：主循环收口、拆参数袋、让扩展真的不需要改 core（约 5 周 / 10 人周）

**目标**：把阶段 1–3 的边界落到主循环；这是解决 `StepRunnerDeps` 57 字段、AgentStepAssembler 中心装配和 Agent/TurnRunner/StepToolExecutor 具体依赖的阶段。

1. **按真实协作关系拆 deps**：
   - `StepRunnerDeps` 现在混合了模型调用、上下文投影/压缩、工具执行、预算计量、安全/证据、观察、hooks、live 等。按用例/生命周期拆成若干小契约，每个协作者只拿到它使用的那几项（例如 `ModelInvokerDeps`、`ContextProjectionDeps`、`ToolBatchDeps`、`StepAccountingDeps`），由模块安装/构造器生成；**不要只是把 57 个字段换成一个 `StepServices` 包再隐藏**。
   - 每个小协作者用构造注入；核心层不再 `new` 安全台账/回执/技能等实现，只接收端口；需要新能力先在端口/模块贡献里加，而不是往参数袋加字段。
   - 删除 `AgentStepAssembler` 对 config/context/security 具体类的大量 import；保留一个很小的“运行时端口束 → 本回合协作者”工厂，或直接把这块交给组合根/模块贡献。`TurnRunnerOptions` 继续保留分组价值，但审计其嵌套字段是否仍然只是参数袋。
   - 所有 `...(x !== undefined ? { x } : {})` 的接线点：要么由类型化工厂/deps builder 自动产生，要么在装配器单点验证“每个字段确实被消费”；加一个配置/依赖的接线测试，不靠注释提醒。第一阶段先建测试再改。
   - `Agent`、`TurnRunner.run`、`StepToolExecutor` 的长方法（≥120 行）：先评估是否职责可分；只拆状态机边界/用例 helper，不制造微类。目标是方法一屏可读、步骤边界明确，不把“类拆小”当 KPI。
2. **工具注册与装配**：`ConfigToolRegistry` 的 80 个 import/621 行变为工具包贡献；`selfVerify`/diagnostics 等装饰通过贡献管线组合。`ConfigBuilder` 的模型/工具/存储等大杂烩按模块切片移位；`ToolStackAssembler` 若只剩组合，可保留为模块 installer 的一部分。
3. **容器/服务定位清理**：核心路径不再 `container.get('...')`/字符串 key；Runtime 结构由组合根静态装配/typed context 提供。第三方插件扩展仍可以保留一个受控、有文档的 SPI；内部调用不得回退到 locator。
4. **入口扩展演练 2/3**：在已拆模块上加一个测试工具包和一个测试协议；确认无 core/central config 改动；记录修改文件数作为扩展性证据。
5. **性能保护**：DI/模块调用保持进程内直接引用，不用反射/动态解析；可选重能力延迟加载；按阶段 0 的实测基线/统计容差测量冷启动/每回合/内存，若缓存从静态迁到实例后重复构建导致回退，用显式共享 pool/缓存注入解决，不回到隐藏全局。

**验收（M3）**：
- `runtime-core` 的跨模块具体依赖为 0；core 到 config/security/receipts/context/adapters 的 import 0（`import type` 仅限公开端口类型，白名单透明）。
- `StepRunnerDeps` 57 字段参数袋消失：每个协作者的 deps 接口只包含其实际读取的非可选字段；不再传递大对象后条件 spread/解构；装配点不靠可选字段漏传靠 TS 静默通过；可以逐项检查，不使用“少量”这种不可验收的词。
- 新增假 model/tool/protocol 不修改 core/中央配置/注册清单（只加模块贡献与测试）。
- 所有既有行为、安全、回执、取消/超时、并发测试/压力测试/协议 conformance、变异门通过，无覆盖率/安全预算下调用豁免掩盖回归。

---

### 9.7 阶段 5：公开面、测试、门禁、文档收口（约 4 周 / 5 人周）

**目标**：让后续演进不再被内部误暴露、体量指标和脆弱测试束缚，同时保留真正有价值的护栏。

1. **API 分层落地**：
   - 明确 `src/index.ts`（稳定 SDK）、`src/extension.ts`（建议新入口：扩展 SPI）、`src/testing.ts`（可选 test doubles）等少量稳定入口；`runtimePublic.ts`/`adaptersPublic.ts`/`contracts/public.ts` 的 wildcard 停止扩张，写入弃用说明和移除路线。仅对已验证被宿主使用的稳定顶层面提供 semver；迁移 examples/README/客户端可用面。
   - 删除“原路径继续导出”的临时 shim（在没有声明消费者时，按 pre-1.0 alpha 的版本策略一次清理；若有真实消费者，给一个明确 minor 弃用窗口+迁移脚本，不无限期保留）。`runtimePublic` 的 120 export-star 是重点；`ModelAdapterRegistry` 等真正公开的扩展类型放 extension SPI。
   - **首批已退役**。清除 `docs/WIRING.md` 中已登记且无生产调用方的 10 个内部转发文件，涉及 JCS 错误、并发请求条目、配置和安全契约。原导入测试改从 foundation 和 contracts 加载对应模块。仍有生产引用或对外导出的路径另行迁移。
   - **稳定入口签名已接入检查**。`api:check` 按 `src/index.ts` 核对具名导出及其可达声明，并在更新快照前独立检查通配转发。新增、删除或变更公开签名需记录差异和迁移说明。
   - **5.4 已完成，5.5 正在迁移**。首批将四个入口的 18 处通配转发改为具名导出。第二批已将三个宿主示例从 `/runtime` 和 `/adapters` 迁至 `/embed` 与 `/maintenance`，保留新旧宿主租约互斥。第三批已将中断恢复契约迁到顶层 SDK，保留内部行为和旧租约兼容测试。第四批已将身份委托契约迁到 `/receipts`。第五批已将挂起请求和 MCP 输入请求的测试改为复用已有公开接口类型。第六批已将 A2A 协议和名片验证迁至 `/embed`。第七批已迁移记忆提取器测试，`/contracts` 现有导出均已具名。第八批已将 `/runtime` 的 116 处通配转发改为具名导出，保留旧租约与子路径兼容测试。第九批已将 `/adapters` 的 44 处通配转发改为具名导出，模型注册测试从公开入口查询规格并创建模型。第十批已将 `/protocols` 的 14 处通配转发改为具名导出，保留 ACP、MCP 和 A2A 接口。第十一批已将 `/agui` 的 41 个名称改为具名导出。第十二批已将插件注册模块最后两处通配转发改为具名导出，`src` 的通配转发已清零。5.5 的旧入口移除仍待弃用期满后复核。
2. **测试重构**：
   - **5.6 包外契约测试已完成**。[四组用例](tests/contract/sdkPackage.test.ts)覆盖顶层 SDK 的配置解析、审批与沙箱拒绝，以及 `/adapters` 的重复注册隔离和 `/receipts` 的签名回执复核。安全用例核对实际执行次数和调用结果配对。
   - **5.7 契约、属性、变异与豁免复核已完成**。[端口契约](tests/contract/runtimePortFailures.test.ts)覆盖故障拒绝、超时和多运行实例取消隔离。审批和存储增加属性与变异测试。逐项复核豁免并收紧预算，现行覆盖率门槛不变。对照数据和分层调整的前提见 [ADR-008](docs/adr/ADR-008-coverage-evidence.md)。
   - **5.8 文档对齐已完成**。[模块手册](docs/modules/README.md)串联架构、API、运维与发布说明。各模块记录责任、不变量、入口、配置与测试。索引、引用与门禁统计由 `npm run docs:modules` 生成，公开入口契约持续检查一致性。
   - 保持/扩大 `tests/contract` 与 `tests/property`、新增模块端口消费者契约；每个稳定入口有一套黑盒用例（不 import 内部路径），尤其是配置解析、回执语义、安全 fail-closed、扩展贡献失败行为。
   - 现有 467 个 coverage wave 测试作为迁移期间的 characterization 资产保留；迁移后按模块 API 归并，删除仅断言实现细节/静态入口/文件路径的重复测试；不要把覆盖率当唯一保留理由，也不要在重构 PR 中一边改行为一边大改期望值。
   - 覆盖率改为分层/关键域地板（核心不变量/安全/审计保持严格），新代码的变异/契约测试优先；v8 ignore 清单逐项销账，新增豁免需 owner/理由/退出条件。`vitest.config.ts` 中 99% 全局数值可在基线记录后经 ADR 调整；调整前必须先有替代测据，不能单纯为过门禁降阈值。
3. **门禁瘦身换硬**：见第 10 节，删除/降级体量指标，新增/升级 5 类风险指标。保留安全/并发/回执/压缩/协议 conformance/变异门；不要因为“简化治理”删任何安全不变量。
4. **文档/注释**：
   - `docs/ARCHITECTURE.md` 成为唯一概念架构文档；模块依赖/配置字段/公开 API 的易变数字由脚本生成或从生成物链接，不手写重复。
   - 迁移过程中对每个模块写一页 README/ADR（own/invariants/public API/config/测试命令）；修复历史记录进 CHANGELOG/ADR，生产注释只留“为什么必须这样/不变量是什么”。
   - 修订 `AGENTS.md` 及 `.agents/skills/coding-style/SKILL.md`（两处同步，按项目要求）：允许模块内纯私有箭头 helper、值类型合并；明确“静态只用于纯逻辑；有依赖/副作用者必须实例注入”；“第二份共享”按语义判断/安全例外；删除用一文件一类/函数数量替代职责判断的表述。规则变化写 ADR。

**验收（M4）**：稳定入口 diff 清晰且文档同步；从稳定入口写的 black-box 契约测试通过；关键域测试/变异/conformance 保持；门禁不再含“行数/文件/导出类数作为成功指标”；构建/测试时间不高于迁移前（或给出可解释的改善）；文档中不再有手写重复字段数/zod 声明与实际不符。

---

### 9.8 阶段 6：持续运营（从 M4 起）

- **所有权**：每个模块在清单/CODEOWNERS 有负责人；跨模块公开 API 变化需 owner 评审；架构负责人每季度（或按版本）复审例外/债务清单。
- **扩展模板**：一个 provider/tool/protocol 模板 PR 骨架（config slice+api+install+contract tests），新能力只按模板加模块/贡献，不往 core/central factory 加字段。
- **门禁评审**：每次新增规则先问“防的是什么真实漂移、是否会被一次性结构重命名绕过、维护成本多少”；优先替换现有弱检查而不是叠加新预算。体量类指标只作为观察，不作为承诺/成功判据。
- **性能与行为仪表**：持续记录冷启动、每回合开销、内存、verify/test 时长、`bench:behavior`、真实长任务基线；每季度看趋势而不是拍固定阈值。架构 fitness functions 的日常红/绿交给 CI，架构评审看例外和趋势。
- **停止条件**：当 M3/M4 达标且连续 2–3 个真实功能/扩展 PR 无需改 core/central config，重构项目按工作包结束，转入常规维护；不要无限追求“静态类更少/文件更小”而消耗业务能力。

---

## 10. 门禁与测试如何改，才能既快又不降稳定

### 10.1 保留/升级/降级的指标

| 当前指标/检查 | 价值 | 处理建议 |
| ------------ | ---- | -------- |
| `arch:check` 文件级 Tarjan、跨层违规、快照一致 | 中高，防粗层违例；0 环是必要非充分 | 保留；**升级**为能力模块矩阵（含公开入口、import type 路径检查），并输出“核心的具体依赖数/模块 SCC”；旧快照生成器继续 |
| `boundary:check` contracts 纯度、protocol 单入口、env 单入口 | 高，防明显绕过 | 保留并随模块结构更新入口；不要靠文本正则允许 barrel 穿透，增加导出解析/静态解析 |
| `god:check` 全局最大类行/方法数 | 中，只防极端；阈值驱动停在 699/150 | 保留为临时防爆炸，但不作为成功 KPI；加入单类/模块棘轮或换为“直接协作者/依赖数/公开 API”等职责指标；新代码不把 700 当目标 |
| `style:check` 无 function/console 等 | 低-中；无 function 本身不是职责 | 保留 console/危险 API 检查；修订规则允许模块内纯 helper，禁止把命名空间伪装成类；不要以静态比例/无 function 作为架构完成判据 |
| `drift:check` 20 项（lines/files/exportClasses/config fields/v8 ignores/docs bytes 等） | 安全/风险项高；体量项易被拆文件/少写文档规避 | **保留** `config.envSites=1`、`config.bareReads=0`、`errors.bareThrows=0`、`errors.unknownSites=0`、`tests.sourceText=0`、安全相关豁免审查；**退役/降级** `src.lines/files/exportClasses/scripts.lines/docs.bytes` 作为只降不升 KPI，改成观察或删除，并取消靠 narrative note 提额；配置项数改用“无主字段=0”代替字段总数；覆盖率改分层 |
| coverage 全局 99% / v8 ignores 411 | 高（基线安全网）但会惩罚正确结构变更、数据有盲区 | 保留关键域地板，降低对全量行覆盖的执念；新增模块端口/行为契约/负例测试；逐项销账 ignore，新增需审批；绝不无替代直接降门槛 |
| mutation/conformance/stress/behavior | 高，行为/协议/安全证据 | 保留；结构重构每阶段运行；把真实模型评测保持独立、不混入无凭据 CI |

### 10.2 建议的新 fitness functions（少而硬）

1. **模块依赖矩阵**：每个模块只能依赖声明模块的 `api`；`runtime-core` 仅 foundation+端口；`import type` 穿透内部也红；跨模块 SCC 必须 0。检查必须读 TS 模块解析/公开入口，不靠目录名前缀猜测。
2. **公开面边界**：稳定/扩展入口只能显式 named export；`export *` 禁用于内部 barrels；内部模块路径不在 package `exports`；新增公开符号必须有 API diff 记录。
3. **不纯静态服务清单**：静态类如直接 import I/O/env/time/随机/具体 adapter，或持有非只读 static 字段 → 除非在组合根/平台 adapter 的明确允许清单并过期复审，否则红；纯静态/math 类不误报。不要用总数/比例做目标。
4. **配置 owner/consumer 完整**：每个字段在唯一 slice 有 schema/default/env/validate/docs/consumer；组合根解析测试覆盖缺省/覆盖/非法/跨字段；运行时层不得 import env 读取实现；任何字段无消费者、未知键静默忽略都红。
5. **扩展变更面/消费者契约**：三个模板扩展夹具（假 provider/tool/protocol）在 CI 中只修改自己模块即可通过；若需改 core/central registry，红。每个公开端口有消费者侧合同测试（错误/取消/超时/失败闭）。
6. **性能/资源基线**：冷启动、每回合额外开销、内存、缓存并发隔离作为可观察指标；先测基线再定容差；架构重构的 PR 不能有统计显著回退，缓存迁移不得通过重新引入隐藏全局单例绕过。

**原则**：每项检查说明它防哪一种具体的退化、怎样被绕过、维护成本是什么；模型检验优先于文字/数量叙事。安全不变量不能用“降低复杂度”交换。

### 10.3 测试策略的具体调整

- **测试金字塔改为模块契约三角**：`domain pure（property/边界）` + `application service（fake ports + 失败/并发）` + `public entry e2e/协议 conformance`。coverage wave 作为临时等价证明（characterization），迁移稳定后合并。
- **fake 通过构造函数/端口注入，不通过静态字段**；时间/随机/文件系统/网络有显式 adapter；并发测试同时实例化两个 Runtime/Session，验证隔离（比单测 `reset()` 更能防回归）。
- **负面测试优先**：配置非法/未知键/权限拒绝/缺证书/超时取消/部分写入/回执篡改/预算超限；这些比正常路径更证明“稳定”。
- **测试迁移顺序**：阶段 1 配置矩阵先写；阶段 2 每个静态服务迁移前后同 fixture；阶段 3 每模块公共端口契约在搬文件前写；阶段 4 主循环失败路径/取消/并发先写；不在最后补测试。
- **性能验证**：用 paired/repeated measurement，记录 median/p95 和噪声；冷启动/每回合调用次数/内存不只看总 benchmark；性能回归定位到新增层数，不把“以后优化”留成无主债。

### 10.4 验收的总“Definition of Done”

一个迁移工作包只有同时满足以下才关闭：
- 行为：原有相关测试 + 新契约/负例测试全绿；不变量未变；`verify` 全绿且未通过新增 ignore/预算上调过关；
- 结构：跨模块依赖矩阵无新增违规；新代码没有非纯静态服务/隐藏全局状态；没有新公开符号泄漏；
- 配置：相关字段单源、有 owner/consumer、解析/默认/文档/测试完整；
- 性能：baseline 无明显回归，缓存/延迟收益有实测而非猜测；
- 维护：删除旧路径/旧代码或登记临时适配器到期；文档/ADR 与代码一致；下一位开发者能从模块入口/构造签名理解它；
- 证据：扩展演练/依赖报告/测试结果可复现。否则“完成”只是编译通过。

---

## 11. 逐文件改造地图（按工作包，不是一次性清单）

> 下表的“新文件”是**建议位置**，最终命名由 ADR 决定。原则是先建契约/测试再搬实现；不要在一个 PR 同时做行为修改、目录大搬迁和配置重命名。路径基于本快照。

### 11.1 配置、环境与默认值

| 文件/目录 | 现状问题 | 具体动作 | 阶段 | 保持不变的约束 |
| --------- | -------- | -------- | ---- | -------------- |
| `src/kernel/config/configFactory.ts` | 150 行 `build` 逐字段拼装；132 字段透传；注释记录九次漏传 | 缩短为委托 `ConfigComposer`/模块组合；删除手写字段清单和条件 spread；装配由 slice 产生 | 1 | 返回对象的有效行为等价；错误码/错误信息可追溯；不新增重复默认 |
| `src/kernel/config/configBuilder.ts` | 30 个具体 import；模型/工具/存储/超时等混合装配；默认常量散落 | 按模块所有权拆到对应 install/factory；模型装饰留在 model-access；超时/存储默认移入 slice；删除大而全的 builder | 1–3 | 模型装饰顺序 `Budgeted(Circuit(Retrying(inner)))` 等不得改变；审批缺省仍拒绝 |
| `src/kernel/config/configSections.ts` | 对 ResolvedConfig 做手工 Pick 视图：总 132 字段中 56 个进入 6 个分区，仍让消费者接触大对象 | 临时保留为只读投影；随着模块迁移，消费者直接接窄 slice；最终删分区表或只留下生成视图 | 1 | 分区不重复字段，不漏读；过渡期单一事实源仍是新 composer |
| `src/kernel/config/configError/configValidation.ts` | 699 行/22 static/20+ Validator；直接读 fs；最长方法 113/150 | 逐域拆到配置 slice 的 schema/refine；skill 读取通过 `SkillManifestReader`；删除整体静态总调度 | 1–2 | 未知键/非法类型/跨字段 fail-closed 保持；错误码/可操作提示不丢；不得以“schema 默认”掩盖非法值 |
| `src/kernel/config/configError/configFieldGuard.ts`、`config/configFieldSpecs.ts`、`configError/configErrorValues.ts` | `NUMBER_FIELDS`/`KNOWN_KEYS`/枚举/数值守卫与类型/validator 重复 | 由 schema 生成/替代；只保留纯通用 guard（若仍被非配置场景复用）；删除重复清单 | 1 | 数值范围/枚举一致；协议常量不要迁移成配置 |
| `src/kernel/config/configKeyAliases.ts`、`configFileCodec.ts`、`configFile.ts`（含 `FileConfig` 类型文件） | 旧扁平键兼容、扁平/嵌套/多接口形状叠层 | 只作为启动层一次性 legacy codec：旧键映射新 slice、标记弃用；明确删除版本；不再让别名进入 runtime 类型 | 1 | 旧配置在过渡期可读且语义等价；不静默接受错键；错误提示指出新键 |
| `src/kernel/config/configError/configErrorValues.ts` 的 `ENV_MAP` 等 | env 名称和 config 字段多处维护 | 各 slice 定义 env 映射；生成文档；统一在前端启动解析 | 1 | `KernelEnv` 仍是 OS env 唯一直读边界；env 只作覆盖/秘密来源 |
| `src/kernel/core/runtimeFlags.ts` | env-only 第二配置面；默认值硬编码（12_000、8h、30min 等） | 启动层 env→配置输入；默认/语义迁移到 slice；删除运行时 `fromProcess`；保留对 0=关闭/非法值等的测试 | 1 | 非法安全阀不得静默关闭；缺省/0/空串/坏值语义逐一保持；不能因迁移改变默认值 |
| `src/kernel/core/agent.ts`、`stepToolExecutor.ts`、`agentCompactor.ts`、`toolResourceGate.ts` 等的 `KernelEnv`/`RuntimeFlags` 调用 | core 读取进程环境；运行输入不完整/不可解释 | 全部改用注入 slice/端口；Agent 不再冻结 env 给主循环用；真正传给子进程的 env 属于外部适配层 | 1–2 | 待执行子进程的环境隔离/凭据传递不得改变；保留可复现输入/策略快照 |
| `src/contracts/ports/config/attestConfig.ts`、`resolvedConfig.ts` 及 `config/` 子类型 | 462 行可选大接口；内部类型（limits、provider、retry）散在 ports；Resolved 继承可选 | 外部输入类型与新 slice 分离；`ResolvedConfig` 由 schema slice 推导/组合，内部只传窄类型；迁移后不再需要“可选贯穿” | 1 | 公开程序化入口兼容按 API 分层策略处理；不让内部类型成为默认公共面 |
| `defaults/limits.json` 及相关 `limitsConfigValidator.ts`、`util/runtimeLimits.ts`、`runtimeLimitsSchema.ts` | 已有较好的数据化/范围规则，但与 runtime flags/适配器默认并存 | 以已有 limits 为模板迁入 slice；范围留在代码或 schema 的单一位置；默认与 env 名同源；清理其他重复 | 1 | 现有优先级/数据校验/fail-closed 保持；`defaults` 作为较大数据表可保留，但必须 schema 化并唯一 |
| `adapters/model/retryingModel.ts`、`adapters/spill/fileSpill.ts`、`autonomy/goalRunner.ts`、`config/configBuilder.ts` | `DEFAULT_RETRY_POLICY`/`DEFAULT_SPILL_*`/`DEFAULT_GOAL_*`/`DEFAULT_SPILL_DIR` 与 config/slice 多处 | 默认归唯一 owner（policy 值对象或 slice）；消费端从注入对象读；删除重复常量或改为内部默认引用同一 schema default | 1 | 重试/外溢/目标迭代默认值和边界行为不变 |

### 11.2 不纯静态服务、全局状态与装配

| 文件 | 具体动作 | 阶段/注意 |
| ---- | -------- | --------- |
| `src/kernel/config/configError/configValidation.ts` | 见 11.1；从静态校验总门改为各 slice compositor，核验 fs reader 注入 | 1–2；最自然的第一改造 |
| `src/kernel/receipts/auditPack/auditPacks.ts`、`auditBundle/auditBundles.ts`、`anchors/rfc3161Verifier.ts` 及相关读取/verifier | 工作流 → `AuditPackVerifier`/`AuditBundleVerifier`/`Rfc3161Verifier` 实例，注入 ArtifactReader/Clock/TrustRootResolver/SignatureVerifier；纯 DER/ASN.1/JCS/哈希保留静态纯类 | 2；安全/格式/verifier 负例先 characterization，禁止改签名/回执格式 |
| `src/kernel/context/projectInstructions.ts`、`projectInstructions/instructionReader.ts` | 删除静态可变 `defaultReader`/静态缓存；Loader 实例构造注入 reader、大小限制、WorkspaceGuard、clock/cache；保留 boundedReader/realpath 遏制 | 2；真实文件大小/符号链接/越界读取测试必须保留 |
| `src/kernel/core/modelRequestHash.ts`、`src/kernel/context/canonical.ts`、`src/kernel/receipts/jcs.ts` | slots 默认归 Session 实例；`Canonical` 与 `Jcs` 纯序列化都归 foundation；输出逐字节一致；先测增量缓存收益再决定是否保留 | 2；`stableStringify`/hash 行为不得变；core 不再因纯算法分别依赖 context 与 receipts |
| `src/kernel/context/repoMap/repoMapEngineProvider.ts`、`repoMapContextEngine.ts` | 静态 shared → 显式 `RepoMapEnginePool`（root 注入；可选进程共享的 refcount/close）；删除测试 reset；缓存失效/一致性保留 | 2；不要牺牲 8.6s 量级索引的实际缓存价值；并发/多 root 测试 |
| `src/kernel/adapters/model/retryingModel.ts`（`realDelay`）、`src/kernel/core/liveSessionRewindRegistry.ts`（`scopes`） | 注入时钟/延迟调度器和每会话/运行 registry；删除静态测试 override | 2；重试退避/jitter、回滚范围保持；采用 fake scheduler 测试而非 `setTimeout` 真等 |
| `src/kernel/core/container.ts`、`composition/serviceKeys.ts`、各处 `container.get/register` | 内部路径改为构造参数/typed module context；string key 仅保留给第三方 SPI（若必须）；禁止内部 `get<T>(string)` 隐藏依赖 | 3–4；公开容器扩展 API 的兼容按 API 分层走，不直接把核心改崩 |
| `src/kernel/core/agentStepAssembler.ts`、`stepTypes/stepRunnerDeps.ts`、`turnRunner/turnRunnerOptions.ts`、`turnRunner/turnServices.ts`、`turnRunner/turnCompletionServices.ts` | 拆 57 字段参数袋为用例/协作者小 deps；删除条件 spread 驱动中心装配；按端口构造；`TurnRunnerOptions` 分组保留但审计嵌套 | 4；行为面最大，必须在有全部失败/取消/预算/并发 characterization 后实施 |
| `src/kernel/config/configToolRegistry.ts`、`config/toolStackAssembler.ts`、`adapters/tool/registryToolPort.ts` | 80 import 大工具表 → 工具包贡献/安装；工具配置/风险/名称由工具 owner 声明；核心只收 ToolPort 贡献 | 3/4；不丢失任何现有工具/顺序/条件启用；内置工具行为等价 |
| `src/kernel/adapters/model/modelAdapterRegistry.ts`、`config/providerPresets.ts`、`adapters/model/*Model.ts` | Registry 表机制保留但去全局单例/中心枚举；标量 provider 贡献；协议 codec 独立；共享 transport/retry；不要把 codec 合成 switch | 3；这是正例升级不是全盘否定；所有模型流式/usage/错误映射测试保留 |
| `src/kernel/bootstrap/attestKernelAssembler.ts`、`composition/runtime.ts`、`bootstrap/attestKernel.ts` | 中心装配逐步变薄为组合根调用模块 install；Runtime 显式字段/typed context 替代 locator；AttestKernel façade 保持稳定 | 1–4；这是唯一可以依赖所有模块实现的地方；不要把业务判断塞回这里 |
| `src/kernel/core/agent.ts`、`turnRunner.ts`、`stepRunner.ts`、`stepToolExecutor.ts`、`stepContextBuilder.ts` | 移除对 config/context/security/receipts 的具体依赖，改注入端口；拆分可读的步骤 helper；保持 session/turn/step 状态归属 | 3–4；只做结构/注入，不改变事件/工具配对/重试/取消语义；先建行为基线 |

### 11.3 模块与扩展边界（建议新增）

| 建议位置（名称待 ADR 定） | 内容 | 验收 |
| ------------------------ | ---- | ---- |
| `src/kernel/config/slices/` | 启动配置层的 `ConfigSlice`/zod schema/default/env 描述/组合器；不读实际 I/O；不放进 foundation | 每个 slice 可单测；zod 只在该启动配置层/模块 config 出现；无模块反向依赖 |
| `src/kernel/foundation/canonical/`（或把现有 `Jcs`/`Canonical` 实现下移） | 规范 JSON/JCS/哈希纯算法，供 receipts/core 共用但无业务依赖 | receipts 不再因纯算法被 core 依赖；输出字节等价 |
| `src/kernel/composition/configComposer.ts`、`moduleManifest.ts`、`moduleContext.ts` | 启动解析、模块清单/贡献/依赖验证、显式构造上下文；唯一触及 file/env 的地方 | 模块矩阵/重复 id/缺失依赖/未知键负例通过；core 不依赖它 |
| 各能力模块的 `config/`、`api/`、`application/`、`adapters/`、`install/`（新路径） | 先从 audit-receipts、model-access、protocols-host 抽起，依阶段 3/4 推广 | 模块可独立测试；扩展演练不碰 core；旧内部 export 清理 |
| `src/extension.ts`、`src/testing.ts`（可选稳定子路径，待 ADR） | 第三方扩展 SPI/test doubles 的显式小面 | 不从 runtimePublic 泄漏内部；有版本/签名契约测试 |
| `docs/adr/ADR-001..00x` | 记录模块图、配置、静态规则、API/门禁/性能决定 | 一页两页；状态/后果/替代关系清楚；后续变更引用/取代 |

### 11.4 公共入口、门禁、测试和文档

| 文件/目录 | 动作 | 阶段 |
| --------- | ---- | ---- |
| `src/index.ts` | 保持小而稳定的顶层（当前 60 符号）；只改变经 API 决策的符号；不要从内部桶继续 `export *` 引入新面 | 5（全程冻结新增） |
| `src/runtimePublic.ts`、`adaptersPublic.ts`、`contracts/public.ts`、`src/receipts.ts`、`embed.ts` 等 | 120/53/46 条 wildcard 冻结并拆分公开类别；内部导出移除/标记 deprecated；例子/集成测试迁移到明确入口；core 不再靠它们当内部依赖 | 5；按真实消费者，不盲目破坏已承诺顶层面 |
| `src/kernel/core/turnRunner.ts:35–38`、`agent.ts:68`、`composition/runtime.ts:523–524` 等 re-export/shim | 盘点消费者；无消费者的旧路径按 alpha API 策略删除；有消费者的给一次明确迁移窗口；不再加新 shim | 5 |
| `scripts/archCheck.ts`、`boundaryCheck.ts` | 增加能力模块清单矩阵、公开入口穿透/类型边检查；旧层检查保留但不再作为终点；解析真实模块声明，不只目录正则 | 0/3/5 |
| `scripts/godClassCheck.ts`、`styleCheck.ts`、`defaults/god-class-budget.json` | 保留极端防线；停止把 700 行/150 行当目标；增加更有意义的静态纯度/依赖/职责检查；修改 AGENTS 的静态规则表述 | 0/5 |
| `scripts/convergenceCheck.ts`、`defaults/convergence-budget.json` 等（`scripts/planCheck.mjs` 已在审计快照后清退，不再列作改造对象） | 保留安全/环境/错误/配置裸读等真风险指标；退役/降级 lines/files/exportClasses/scripts.lines/docs.bytes 等体量 Kpi；禁止用 narrative note 长期提额；删重复台账/生成其中的派生项 | 0 定方向，5 实施 |
| `vitest.config.ts`、`tests/coverage/**`、`tests/contract/**` | 分层覆盖；新契约/负例/隔离测试；wave 覆盖作为迁移期 characterization，完成后归并；`v8 ignore` 逐项销账；不在重构 PR 里整体降低阈值或批量改期望 | 2–5 |
| `AGENTS.md` 与 `.agents/skills/coding-style/SKILL.md` | 两处同步：纯静态可留、静态服务禁；模块内纯 helper允许；按内聚而非一类一文件；第二份共享按语义/安全分级；提交纪律/门禁同步 | 0/5 |
| `docs/ARCHITECTURE.md`、`CONVERGENCE.md`、`API.md`、`OPERATIONS.md` | 从生成物引用模块图/配置/API；删过期的手写重复（128 字段/6 分区 56 字段、zod 声明等）；加模块 README/ADR；历史叙事移出生产注释 | 全程，阶段 5 收口 |
| `package.json`、`src/*Public.ts` 入口、`examples/*` | 入口声明与导出闭包最终只含稳定 SDK/扩展 SPI；examples/README 迁移；可选重包延迟加载检查 | 5 |

### 11.5 “鸡肋/历史沉积”处置清单（先验证后删）

- **可优先退役/收缩**：`runtimePublic` 内部桶、`adaptersPublic/contractsPublic` 的 wildcard 泄露、无条件保留的内部 re-export、静态测试 hook（`realDelay`/`defaultReader`/`RepoMap...reset` 等）、核心内部走 string key 的 `Container`、被 schema 取代的手写 `KNOWN_KEYS/NUMBER_FIELDS`/重复 Validator/重复默认常量、体量型 drift 指标、过期手写文档数字。
- **先验证、不可盲删**：`defaults/*.json`（部分有真实引用/安全默认）、`ConfigKeyAliases`（用户旧配置可能依赖）、`Container` 第三方扩展 API、`RepoMap` 共享缓存（性能价值已实测）、`turnRunner` 旧类型 re-export（可能有外部消费者）、所有 `tests/coverage` 用例（重构判定依据，先归并/保留关键等价测试）。没有清单/消费者证据不做全仓删除。
- **明确不要动（核心资产）**：事件 append-only、回执链/签名/审计格式语义、`ToolExecutionGate`/`EffectExecutor` 副作用裁决顺序、Session/Turn/Step 状态归属与取消语义、fail-closed 默认、协议 conformance/安全负例测试、纯静态 canonical/哈希/schema 等。

---

## 12. 风险登记与停机线

| 风险 | 概率/影响 | 触发信号 | 缓解措施 | 停机/回滚 |
| ---- | --------- | -------- | -------- | -------- |
| 配置迁移改变默认/优先级/`0`/空串语义 | 中/高 | 基线 fixture 差异；运维升级后行为变化 | 机器清点每字段语义；每 slice 写解析矩阵；启动层单一 ConfigSnapshot + 无默认/无校验/无 env 的 legacy projection；安全项不静默 fallback；先试点链 | **revert 该提交/回退部署版本**并停下，不在同一进程中把该字段切回旧读取逻辑（会有第二默认/第二 env）；若确需运行时双启动，必须两套完整启动器均可测试，安全字段不自动回退 |
| 安全/审计解耦导致 fail-open 或顺序变化 | 中/高 | 拒绝测试变绿；回执/事件序/哈希差异；异步观察者漏记录 | 同步端口保持原调用顺序；端口契约负例/篡改/超时测试；security owner 评审；先 audit 后 policy；所有变更 fail-closed | 立即回滚对应模块到旧直连，不发布；“解耦”不能牺牲安全 |
| 模块搬迁/改名导致大规模冲突、Git 历史丢失、类型污染 | 高/中 | 大 PR、import 改错、测试无法局部跑 | 一模块一迁移；先契约/新入口并行；codemod 生成路径改动；`git mv` 保持 history；不夹带行为改动；干净树 | 回滚该模块迁移 PR；旧实现保持可运行 |
| 测试/门禁在迁移中大量红，团队为过门禁放水 | 高/中 | 新增 ignore/降阈值/上调预算；改测试期望来适配 bug | 阶段 0 先写 characterization；重构只允许“行为等价”测试通过；门禁规则改动走 ADR；不删除安全门 | 暂停迁移，先修测试/边界；禁止用豁免掩盖回归 |
| 性能回退（DI/模块多一层、缓存失效） | 中/中 | cold import/每回合 p95 上升；RepoMap 重复索引；内存涨 | 不引入反射/字符串解析；显式共享池；保持缓存与同实例复用；阶段 0 测基线；benchmark 对比 | 回退该实现；不恢复静态全局为默认修复，用注入共享 pool 解决 |
| 公共 API 破坏真实消费者 | 中/中 | examples/宿主升级失败；issue/构建红 | 先盘点实际使用；内部 alpha 桶按政策；稳定顶层给弃用窗口/迁移指南；api diff | 保留旧入口薄适配（有到期日）；不要默默长期双实现 |
| 范围膨胀，重构变成长期不交付的新项目 | 中/高 | 每阶段延期、为“以后可能需要”拆更多模块/造通用框架 | 阶段退出标准；每次只做一个可交付垂直切片；3 个扩展演练验收；停止条件；不做微服务/不造 DI 容器 | 回到上一个 M 里程碑，砍掉新增抽象；优先释放可交付价值 |
| 脏工作区/并发改动污染基线与评审 | 审计时曾存在，后续已提交；中 | 无法区分回归来源 | 先由现状负责人落实基线；重构 PR 与当前功能改动隔离；记录快照 commit | 重基/重做当前工作包，不在脏树继续大改 |

---

## 13. 知识与方法调研（本方案依据，不只是概念引用）

以下来源只用于设计原则判断，不替代对本仓事实的核对：

| 来源 | 关键观点与本方案的用法 |
| ---- | ---------------------- |
| David L. Parnas, *On the Criteria To Be Used in Decomposing Systems into Modules* (CACM, 1972), DOI [10.1145/361598.361623](https://doi.org/10.1145/361598.361623) | “按要隐藏的设计决定拆模块，接口只暴露尽量少的内容”。本方案按模型协议、安全策略、审计格式、配置所有权等变化原因分模块，而不是按 types/static 文件或技术层一步切死；也解释了为什么 770 个 contracts 微文件不是强解耦。 |
| Martin Fowler, [Strangler Fig Application](https://martinfowler.com/bliki/StranglerFigApplication.html) / [Legacy Seam](https://martinfowler.com/bliki/LegacySeam.html) | 渐进替换要找到 seam/enabling point、保持旧系统运行、每步单独交付；不是推倒重写。用于本方案：模块迁移先以端口+组合根共存、按模块切换、最后删旧；C 只借局部方法。 |
| Martin Fowler, [Inversion of Control Containers and the Dependency Injection pattern](https://martinfowler.com/articles/injection.html) | 重点不是用容器，而是**把服务配置与使用分开**；Service Locator 会隐藏依赖。用于反对内部 `Container.get(string)`，支持构造注入/组合根；也提醒 DI 不是为了风格，而是显式依赖和可替换。 |
| Martin Fowler, [Microservice Trade-Offs](https://martinfowler.com/articles/microservice-trade-offs.html) | 模块化收益来自边界，不来自网络；“monolith 也能有强模块边界”，微服务带来分布式复杂度和后期一致性成本。用于选择模块化单体而不是拆微服务；边界必须可执行，不能只在目录上。 |
| Shopify Engineering, [Deconstructing the Monolith](https://shopify.engineering/deconstructing-monolith-designing-software-maximizes-developer-productivity) | 从按技术概念组织转为按真实业务概念/组件，清晰公开 API、工具追踪跨边界调用、逐步消除意外/循环依赖；同时提醒模块化需要强制执行。用于第 2 节模块地图，以及第 10 节模块依赖矩阵/fitness functions。 |
| Thoughtworks Technology Radar, [Architectural fitness function](https://www.thoughtworks.com/radar/techniques/architectural-fitness-function) 与 Fowler, [Governing data products using fitness functions](https://martinfowler.com/articles/fitness-functions-data-products.html) | fitness function = 对实现是否接近设计目标的自动检验；持续、可执行治理优于人工审计/叙事。用于把“模块矩阵、核心隔离、配置 owner、静态纯度、扩展变更面”做成少数硬指标，替代体量 KPI。 |
| Michael Nygard, [Documenting Architecture Decisions](https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions) | ADR 一页两页，记录 Context/Decision/Status/Consequences，可标 deprecated/superseded。用于把当前代码里大量事故叙事迁到短记录，避免重复/过期；也是后续规则变更可追溯的基础。 |
| [The Twelve-Factor App — Config](https://12factor.net/config) | 部署间变化的配置与代码分离，env 适合作为环境值的来源；内部 code wiring 不属于运行环境配置。用于 A/B/C/D 配置分类：密钥/部署用 env/密钥管理；模块接线留代码；不把协议常量、业务规则一律 env 化。 |
| Martin Fowler, [Technical Debt Quadrant](https://martinfowler.com/bliki/TechnicalDebtQuadrant.html) | 区分有意的短期取舍与结构债；设计要能创造长期交付速度。用于本项目判断：47 天高速增长留下的是“增长债务”，应优先偿还会让后续每个功能都付利息的配置/边界/静态服务债，而不是先做无收益的风格洁癖。 |

另外，本报告认为“结构规则必须由机检/测试执行”与 Thoughtworks 的 fitness functions 方向一致；这也是为什么阶段 0 要写 ADR 和基线，阶段 3 之后才把模块约束提升为门禁，而不是只更新文档。

---

## 14. 最终建议与立即行动清单

### 14.1 最终选择

**选 B 的终态，按 A 的节奏交付，只在有界模块采用 C 的绞杀/只读对照方法，拒绝全内核重写。**

- **目标**：边界可执行的模块化单体；`runtime-core` 只依赖稳定端口；每个能力拥有自己的配置/校验/实现/安装贡献；小稳定 SDK + 独立扩展 SPI；纯计算保留静态，I/O/编排/状态用实例注入；模块依赖/配置/公开面用少量硬 fitness functions 守住。
- **不要做**：不要再加一套无主配置/全局静态服务/向 `runtimePublic` `export *`；不要用“再拆文件/再调行数预算/再写 incident 注释”代替结构治理；不要为了“静态占比下降”把所有纯数学类改成实例；不要没有基线就宣称快/稳。
- **不要等完全重构才交付**：每个阶段都保留旧 façade、以等价测试护航、按垂直切片释放；先让配置链、前两个模块、三个扩展演练带来可观察收益。

### 14.2 未来 10 个工作日可以具体启动的事

实施进度见[后续工作和验收条件](docs/OPTIMIZATION_BACKLOG.md#后续工作)。本节保留立项时的安排，历史数字不代表当前剩余工作量。

1. 复核时已处于干净、可追溯基线（原未提交改动已进入 `c11f16a1` 等提交，报告/标准提交为 `65e1542f`/`7a1600de`），且完整 `npm run verify` 已通过；执行时先同步选定基线，再跑一次 `npm run verify`、`npm test`/coverage、`bench:cold`/`bench:behavior` 记录耗时/测试数/性能基线。若工作树又不干净，先按 9.1 处理。
2. 写 ADR-001…005：模块矩阵、配置单源、静态规则、API 三层、门禁/测试方向；约定每个模块一个 owner。
3. 生成字段总账：132 配置字段 + 98 env + `RuntimeFlags` + defaults 的 owner/分类/重复/默认来源；标出删除/保留/需产品决策项。
4. 做第一条配置链试点：`limits` + `modelRetry/Circuit` + `RuntimeFlags` 中 loop/skill/token 旋钮，写出 `ConfigSlice` 最小契约 + `ConfigComposer` + 解析矩阵测试 + 生成文档。
5. 用一条垂直 PR 删除对应字段的一个手工透传点/一个 `RuntimeFlags.fromProcess()`，证明“字段改了、装配不再漏、文档自动对”。
6. 冻结 `runtimePublic.ts` 的新增 `export *`；列出现有公开桶消费者/示例，把 `src/index.ts` top-level 60 与实际使用面对齐。
7. 列出前三个静态实例化候选（配置校验、ProjectInstructions、ModelRequestHash）及其 fake 端口/characterization 用例；实现其中一个作为模板。
8. 针对已有失败/安全负例与配置矩阵新增契约测试，确认 `verify` 不因新增豁免或阈值下调而过关。
9. 开始写模块清单/依赖矩阵检查的“虚拟基线”：先报告不阻断，确认数据正确后对新增违规阻断；把 global 的 lines/files/exportClasses 心态换成这组风险指标。
10. 在第一个模块迁移前，由安全/回执 owner 完成同步边界评审：哪些观察者必须同步、哪些端口不可 async/不可可选失败；把结论落到 ADR/测试，而不是需要口头记住的惯例。
11. 按 §9.4 第 6 项逐个清理不必要的静态方法。语料遍历、索引构建、缓存 TTL 和工作区技能发现已迁移。插件指标改由各加载器独立计数。缓存、进程编号与诊断汇总的保留条件见[共享状态复核](docs/STATIC_REVIEW.md#隐藏状态)。

### 14.3 “到什么程度就停”

当以下全部为真，认为架构治理达到目标，转入常规维护；不要继续为审美重构：

- 能力模块依赖无环、`runtime-core` 不再依赖具体 config/adapters/security/receipts/context，模块间只走公开 API；
- 已迁移配置域 100% 单源且每个字段有 owner/consumer；运行时没有隐式 env 分叉；安全/默认/回退语义有测试；
- 不纯静态服务/隐藏可变状态已按清单清理，剩余纯静态是纯计算或明确登记的启动/平台适配器；测试不再靠静态 reset/覆写；
- 三条真实扩展路径（provider/tool/protocol）有可重复测试，新增无需改 core/central assembly；
- 稳定 SDK/扩展 SPI/内部入口清晰，内部 barrel 不再泄漏；关键测试/变异/conformance/安全门禁保持且不靠体量指标；
- 连续真实功能 PR 的改动面/测试成本/冷启动/回合延迟没有恶化，且团队能说明“为何这样拆”和如何新增能力。

若达到 M3（核心隔离、配置单源、静态关键点清理）但跳过部分 P2 清理（例如尚未完全退役所有旧桶），也不应无限拖延；按风险和真实消费者安排后续工作，别让“完美架构”成为下一个维护负担。

---

### 附：可复核的证据索引（重要）

| 主题 | 本仓落点（快照） |
| ---- | ---------------- |
| 分层/机检零环与配置字段声明 | `docs/ARCHITECTURE.md:8–32, 38, 161–191`；`scripts/archCheck.ts`；`defaults/convergence-budget.json` |
| 配置 schema 声明 vs 实际 | `docs/CONVERGENCE.md:16`；`src/kernel/config/**` 无 zod；`src/kernel/config/configError/configValidation.ts:34–115`；`configErrorValues.ts` / `configFieldSpecs.ts` |
| 配置手工透传/漏传历史 | `src/kernel/config/configFactory.ts:146, 159, 165, 171, 174, 196, 238, 246, 290, 309, 345`；`src/kernel/config/configBuilder.ts:59–60, 176–198, 485, 532` |
| 第二配置平面/硬编码默认 | `src/kernel/core/runtimeFlags.ts:12–93`（含 41/88/93 行）；`src/kernel/core/agent.ts:78–80`；`src/kernel/core/stepToolExecutor.ts:73` |
| 字段参数袋/装配 | `src/kernel/core/stepTypes/stepRunnerDeps.ts:47–272`；`src/kernel/core/agentStepAssembler.ts:155–157, 160–230+`；`src/kernel/core/turnRunner/turnRunnerOptions.ts:8–27` |
| 静态服务/隐藏状态用例 | `src/kernel/context/projectInstructions.ts:18, 30–40, 416`；`src/kernel/core/modelRequestHash.ts:40, 74, 125–126`；`src/kernel/context/repoMap/repoMapEngineProvider.ts:41–84`；`src/kernel/adapters/model/retryingModel.ts:231`；`src/kernel/core/liveSessionRewindRegistry.ts:11–21` |
| 静态 I/O/大静态类 | `src/kernel/config/configError/configValidation.ts:1, 34–115`（node:fs）；`src/kernel/config/configToolRegistry.ts`（80 imports/621 行）；`src/kernel/receipts/auditPack/auditPacks.ts`；`src/kernel/receipts/anchors/rfc3161Verifier.ts` |
| 显式兼容 re-export/大 barrel | `src/kernel/core/turnRunner.ts:35–38`；`src/kernel/core/agent.ts:68`；`src/kernel/composition/runtime.ts:523–524`；`src/runtimePublic.ts`（120 条 export *）；`src/adaptersPublic.ts`；`src/contracts/public.ts` |
| 服务定位器 | `src/kernel/core/container.ts:8–119`；`src/kernel/composition/serviceKeys.ts` |
| 测试/门禁形状 | `vitest.config.ts:23–99`；`scripts/godClassCheck.ts`；`defaults/god-class-budget.json`；`defaults/convergence-budget.json` 的 20 项；`src/runtimePublic.ts` 等 |
| 不可回归不变量/正例 | `src/kernel/core/appendOnlyEventLog.ts`、`core/loop/toolCallPairing.ts`、`context/contextCompactor.ts`、`receipts/receiptChain.ts`；`core/stepToolExecutor.ts`、`core/effects/effectExecutor.ts`；`adapters/model/modelAdapterRegistry.ts`、`core/turn/turnPolicy.ts`；`tests/contract/**`、`tests/property/**`、`vitest.config.ts` |

> 备注：证据索引中的复杂行号段落是“起始–结束”范围/邻近行；审计中的 AST 统计与官方 `god:check` 的口径略有差异（官方仅扫 TS 类 968；本报告纯静态占比使用 TS-only 的 398/933 计算，而 `.mjs` 也会被 arch 扫描）。以本仓实际文件为准；若后续提交改变文件，请先重跑基线工具再引用数字。

---

## 15. 文档复核与修订记录（2026-12-19 第二轮）

对方案、项目代码标准 skill、`AGENTS.md`、随包 harness-core 技能及其 README 做了逐条交叉核对，发现并修正以下问题（均是文档/规范修订，不代表对应代码改造已完成）：

1. **基线与快照状态**：原报告以“当前有大量未提交改动”的现在时叙述。现明确正文数字/行号是审计快照 `93ebd836`+当时改动；复核时工作树已干净、完整 `npm run verify` 已通过，原未提交改动已进入 `c11f16a1` 等提交，报告/标准也有独立提交。删除“先提交当前脏树”的时态误导；阶段 0 改为在选定基线重跑。
2. **口径与数字**：区分 AST 全源（2,955 文件/201,872 行，含 MJS）与门禁只计 TS（复核时 `src.files` 2,954/2,954、`src.lines` 201,556/201,560），不再用不同口径直接比较；DRIFT 指标 20 项（原写 19）；文档中 128 字段/56 分区改为“总 128 字段、其中 56 个字段进入 6 个分区视图”；修正 TS 书/发行为/兼容配置输入等笔误。
3. **工期与人周**：删除“12–16 周”的无依据承诺。阶段预算合计 38 人周；串行关键路径 23–25 周；3 人并行只能在依赖允许处压缩且需资源计划。A 是较早退出（8–12 人周），B 总预算 36–48 人周且已包含 A 的产出，不再把 A/B 当独立项目重复相加。
4. **优先级与顺序一致**：明确先配置治理、再做限定范围内静态实例化、随后模块贡献与 core 隔离的实际顺序；core 隔离是终局硬约束，阶段 1–2 不得新增 core 对具体实现的依赖。
5. **预算迁移规则**：指出体量预算零余量与新增 slice 文件的矛盾；阶段 0 以 ADR 设定仅针对结构性体量指标的一次性、有 owner/到期/旧值不可达说明的迁移额度；安全/风险指标不得上调，优先同 PR 净零，禁止 `drift:update` 自动提额。阶段 5 退役体量指标时同步清理额度。
6. **配置过渡闭环**：确定新 slice/迁入字段用仓库已依赖的 zod（初审时尚未启用，现已接入配置切片），zod/schema 放启动配置层而不放进只依赖自己的 foundation；同一字段只能有一个校验 owner，未迁字段沿用旧 Shape owner；启动层只解析一次形成唯一 `ConfigSnapshot`，未迁字段生成无默认/无校验/无 env 的只读 legacy projection；回滚改为 revert 提交/部署，不再声称同一进程可自然回退“旧读取路径”；补入脱敏有效配置来源摘要与显式热更新语义。
7. **模块贡献类型安全**：删除 `ReadonlyMap<PortId, unknown>` 匿名端口表；贡献改为具名强类型字段或泛型 token，required/optional 明确，缺失/重复必需审计/策略/安全端口启动失败；端口归消费方公开面所有。另加当前目录→逻辑模块的过渡归属，明确目标组件尚不存在、不得伪造或引用不存在 ADR。
8. **迁移方法安全**：区分“纯读取/校验/投影只读 shadow 对比（双算不双写）”与有副作用路径——签发/append/事件/计量/工具/网络等始终只能一个 authoritative writer；原子切换后停旧，失败 fail-closed，绝不自动启用第二 writer。删除会破坏单 issuer/seq 链的泛化“双跑”说法。
9. **路径与事实**：修正 `src/kernel/container.ts` → `src/kernel/core/container.ts`、`config/configErrorValues.ts` → `config/configError/configErrorValues.ts`、`FileConfig` 定义应归 `contracts/ports/config/fileConfig.ts`；纠正 `Canonical` 实际在 `context`、receipts 中是 `Jcs` 的归属；把已清退的 `scripts/planCheck.mjs` 从现存改造对象中移除（仅保留历史 churn 数字）。
10. **随包技能与标准口径**：修正 `attestkern-failure-handling` 把校验失败/依赖缺失写成返回空结果的 fail-open 矛盾；`attestkern-tool-registration` 不再要求把落盘/只读/联网/plan/审批/串行等独立安全轴合并成单一风险枚举，写明当前真实的 `TOOL_NAMES`/`ConfigToolRegistry`/plan/ask/mutating/write 接线和债务登记；补清 zod→Shape 过渡、当前不存在目标模块/贡献 API 时如何最小接线；修正 `RuntimeFlags.fromProcess()` 禁止范围（core 全面禁止新增，列出存量债务）；修正 strict TS 对 `Map.get` 与 ArrayAt 的错误归因；修正依赖策略的数量/包名/缺依赖不许 fail-open；重写内置技能 README（实际 14 条、删除失效命令/文档/忽略规则说明）；同步更新 gate-runner 为“从 package.json 读事实”、context-compaction 的旧路径、历史研究引用退役说明。

**剩余边界**：本轮只修文档和随包技能语料；能力模块矩阵、静态纯度/可变静态、ConfigSlice owner/consumer、公开入口导出与迁移额度的自动门禁仍须按第 9–10 节实施。规范中已明确“现在评审即按新规则拒绝新增违规；未机器化的规则登记为迁移任务”，不把本轮文档修订当作这些自动化的完成证据。
