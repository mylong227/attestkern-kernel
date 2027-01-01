# 01　只用 AttestKernel 接入

[总需求](README.md) · [全部导出迁移清单](08-exports.md) · [验收计划](07-acceptance.md)

**最高优先级。** 接入者只安装一个包、从包根导入一个名字。普通任务只学创建、运行、关闭。持久化、审批、流式输出、续跑、审计、外部工具、协议服务也只能从这一个对象进入。内核负责选择实现、组装、校验、资源释放和错误归类。

**交付边界**　当前源码包含 SDK-01 兼容入口、SDK-02 任务配置和 SDK-03 任务结果。字符串和带任务专用字段的对象返回六项操作，既有宿主继续使用原实例。SDK-04 至 SDK-06 及后文的最终形态是后续设计。

## 今天可用的最短路径

从当前源码执行 `npm run build`，在工程外目录生成候选包并安装到空项目。把下例保存为 `main.mjs`，用 `node main.mjs` 运行。尚未发布此变更的版本使用 `AttestKernel.create()` 离线体验。应用正式接入时锁定验收过的具体版本。真实调用需要宿主准备对应厂商凭据、网络和预算。使用本地模型也要先有可用端点和模型。未在本次调研中发起付费调用。

```js
import { AttestKernel } from '@attestkern/kernel';

const kernel = await AttestKernel.create('mock');
try {
  const result = await kernel.runTask('只用一句话介绍自己，不使用工具。');
  process.stdout.write(result.finalText ?? '');
} finally {
  await kernel.close();
}
```

模拟模式仅用于验证安装与生命周期。宿主配置 `DEEPSEEK_API_KEY` 后可改为 `AttestKernel.create('deepseek')`。真实改代码不得把模型返回文本当成验收成功。单次使用在 `finally` 关闭，常驻服务每个可信作用域复用实例，在服务退出时关闭。

### 证据与对照

| 观察项 | 当前证据 | 目标 |
|---|---|---|
| 安装后第一步 | 基准版本 README 第 33 行的 model 没有定义，本机原样运行退出 1。[现有首段](../../../README.md#快速开始)已改为显式模拟。[模型快捷示例](../../../examples/model-shortcut.mjs)保留对象接法 | README 第一段零凭据可跑，第二段只指定模型。示例不需要理解适配器 |
| 根导出 | [根入口](../../../src/index.ts) 25 个运行时值、35 个类型。[边界承诺](../../BOUNDARY.md#L54)覆盖 60 名 | 目标破坏性版本只保留 AttestKernel 一个具名值，类本身也作为同名类型。零额外具名类型 |
| 可发现的复杂度 | [完整类](../../../src/kernel/bootstrap/attestKernel.ts)按公开名称去重为 42 项，含构造器、静态工厂、方法及字段。旧实例仍可访问 runtime、agent、config、storage，新入口只返回六项操作 | 仅工厂可构造。实例第一层最多 6 个日常方法和 4 组按需业务操作，不暴露底层实例 |
| 初始化 | [创建输入](../../../src/kernel/bootstrap/attestKernelTypes/attestKernelInput.ts) 有 16 项并允许透传大配置，[配置表](../../CONFIG_OWNERSHIP.md)有 110 个用户字段 | 演示无需参数，使用真实预设只指定模型。普通用户不需要学习配置表，禁止用新的万能透传对象掩盖迁移 |
| 完整场景 | [手写装配](../../../examples/headless.mjs)、[工作台](../../../examples/workbench.mjs)、[租约](../../../examples/host-integration/leased-session.mjs)均有多入口接线 | 同一导入方式覆盖所有示例。迁移要检查真实依赖、文档、声明和发布包 |
| 同类体验 | [Codex SDK](https://developers.openai.com/codex/sdk/)通过客户端和线程运行、续接。[OpenAI Agents SDK](https://openai.github.io/openai-agents-js/guides/quickstart/)以 Agent 和 run 组织接入。[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)提供内置工具和循环 | 追平“准备凭据即首跑”。争取在同一个对象内进一步完成审批恢复、可交付判断和证据导出。用新用户实验判定是否更简单 |

## SDK-01　一个公共入口与最少日常操作 · P0

### SDK-01 代码结构与落地顺序

**本轮落地界限**　提供只导入 AttestKernel 的直接调用方式。选择字符串重载是为了保留既有 `create()` 和 `create(options)` 的返回类型、运行时行为及内部依赖。新路径直接返回一个不可扩展的任务操作对象，既有完整实例仍可用。公开构造器私有化、旧路径删除和全量类型收口属于 SDK-06 的破坏性切换。此处不增加新的包入口、静态别名或客户端构造步骤。

| 调用 | 返回 | 用途 |
|---|---|---|
| `AttestKernel.create('mock')` | 六项任务操作 | 离线首跑，使用现有默认 MockModel |
| `AttestKernel.create('deepseek')` | 同上 | 使用厂商预设和启动环境中的凭据 |
| `AttestKernel.create('ollama:qwen3:8b', { workspaceRoot })` | 同上 | 保留首个冒号之后的完整型号。实际请求需要本机模型服务 |
| `AttestKernel.create()`、`AttestKernel.create({ model, ... })` | 原有 AttestKernel 实例 | 兼容现有业务、类型提取、端口注入与高级操作 |

**文件与对象**

| 位置 | 责任和边界 |
|---|---|
| [attestKernel.ts](../../../src/kernel/bootstrap/attestKernel.ts) | 仅扩展 create 的重载及结果选择。将原对象签名放在重载列表最后，保留既有 Parameters、ReturnType 的推导。启动只走一次原装配器 |
| [attestKernelAssembler.ts](../../../src/kernel/bootstrap/attestKernelAssembler.ts) 与 [配置入口](../../../src/kernel/bootstrap/attestConfigInput.ts) | 继续负责模型、环境快照、策略、存储、启动失败回收。字符串与任务选项先经 [TaskSetup](../../../src/kernel/bootstrap/taskSetup.ts) 校验并映射为原输入，不直接读取环境，不创建第二份默认值 |
| [任务契约](../../../src/kernel/bootstrap/attestKernelTasks.ts)、[任务执行与绑定](../../../src/kernel/bootstrap/kernelTaskRunner.ts)、[任务输入](../../../src/contracts/ports/runtime/agent/taskInput.ts) | 把命名参数映射到已有执行链。只给出 runTask、resume、resumeSuspended、cancel、capabilities、close。不发布新根名称或暴露原实例引用 |
| [签证收尾](../../../src/kernel/bootstrap/kernelCertificates.ts) | 从原入口移出同一份签发逻辑，新旧调用共用提交校验、会话锁、落盘和关停计数。保留手动导出复用事件快照的语义 |
| [组合代理](../../../src/kernel/composition/agent.ts)、[核心代理](../../../src/kernel/core/agent.ts)、[会话运行时](../../../src/kernel/core/agentSessionRuntime.ts) | 调用级取消必须绑定当前执行持有的取消令牌。争用失败者不能取消已持有会话的任务。复用原会话编号、预留、锁和释放逻辑 |
| [能力读取](../../../src/kernel/bootstrap/kernelCapabilityReader.ts)、[关闭逻辑](../../../src/kernel/bootstrap/kernelShutdown.ts) | 只返回安全能力信息，读取不发模型请求，关闭继续使用原幂等逻辑，不引入另一个生命周期 |
| [包外契约](../../../tests/contract/sdkPackage.test.ts)、`tests/fixtures/sdk-consumer/` | 在独立消费目录验证导出、声明、运行态可见性、取消、并发和旧消费者，随后用真实候选包重复 |

**从创建到关闭的调用关系**

```text
应用只导入 AttestKernel
└─ create
   ├─ 字符串或带任务专用字段的对象 → TaskSetup 校验任务键、冲突与互斥 → 映射为原 AttestKernelInput
   └─ 无参或只含旧字段的对象 → 沿用原始输入
      ↓ 两条路径都只装配一次
   AttestKernelAssembler.assemble → 构造内部实例，启动失败由装配层回收；任务路径按需打开自有存储
   ├─ 无参或旧对象 → 返回完整实例，保留原有参数顺序
   └─ 任务路径 → KernelTaskRunner.bind → 只返回六个绑定操作，结果经 TaskResult 投影
      ├─ runTask / resume → 检查关闭状态与验证占用 → Agent → 预留会话
      │  ├─ 绑定本轮信号 → 获取执行锁 → 检查历史 → 执行 → 存档
      │  └─ 所有出口释放预留与监听，完成时按原有配置处理签证
      ├─ resumeSuspended → 非空决策 → 原有挂起校验与执行链
      ├─ cancel → 校验目标编号 → 只取消该编号在当前实例的回合
      ├─ capabilities → 复制能力快照
      └─ close → 原有关闭流程，重复调用共享结果
```

**一次调用的执行顺序**

1. 先固定旧版测试，包括无参模拟、显式对象、宿主注入和旧构造用例。补充新消费者，验证当前版本尚不能接受字符串直接创建。不能修改旧调用的预期让测试通过。
2. 字符串分支只接受模型标识和可选的工作目录、步数上限。未知选项和空模型应报错。保留 `mock` 给显式演示，其他字符串交给原模型快捷解析器。显式厂商缺少凭据不得使用模拟结果。
3. 装配成功后只交付六个操作，方法可独立取出调用，禁止通过对象字段、原型或类型提示拿到 runtime、agent、config、原始存储等内部对象。能力查询继续区分模拟和配置后未探测。
4. `runTask(text, { sessionId, images, files, signal })` 支持系统生成编号或受控显式编号。`resume(id, text, { images, files, signal })` 只延续已有任务。挂起恢复沿用既有命令核验。三个任务入口的返回值见 SDK-03。
5. `cancel(id, { reason })` 只针对明确会话，遗漏或空白目标直接拒绝。调用方提供的 AbortSignal 在占位后绑定，到释放时解除。预取消、同名竞争、旧信号延迟触发、失败退出和一个实例关闭均不得干扰其他任务。
6. 对照旧结果签发与关停路径，确保没有跳过审批、计费、回执、关停检查。重新生成并核对声明差异，仅接受新重载、相关任务类型及必要的调用链签名变更。旧入口数量与名称在本轮保持不变。

**测试顺序**　先跑旧消费者和新增失败用例，再跑定向构建、严格类型、包外测试、取消与重启反例、API 和边界检查。最后在工程外装入同一份候选包重跑最短示例。出现兼容性问题先撤回字符串重载与任务投影，不改旧入口语义。

**用户故事**　作为应用开发者，我能只看一屏示例完成首跑，升级实现时不用改导入。责任方为启动组合层、SDK 维护者。先完成 SDK-06 的消费清点，首跑修复可立即做。

1. 在现有包外测试创建空目录，只装候选 tarball。写下 JavaScript、严格 TypeScript 两个新消费者及一个旧版消费者。分别记录包根可见名称、补全内容、声明依赖及失败点。禁止从源码树或工作区路径加载。
2. 以现有 [AttestKernel.create](../../../src/kernel/bootstrap/attestKernel.ts) 为唯一推荐装配入口，继续委托 [AttestKernelAssembler](../../../src/kernel/bootstrap/attestKernelAssembler.ts)。SDK-06 再把 parts 构造设为内部并迁移直接 new 的调用。不要增加第二个 Client、init、run 别名、字符串服务查找或另一套执行循环。
3. 将会话、存储、模型、审计队列和协议句柄留在实例私有状态。公开方法只提交意图，执行仍交给原所属模块。首次使用才装入重能力，必需端口缺失时在放行操作前报明确错误。
4. 默认入口提供下表 6 个方法。其余能力按 SDK-04 的四组组织。组对象只含有类型的业务操作，不能按字符串获取任意实现，也不能变成另外四套需要创建的 SDK。
5. 日常示例只展示创建、运行和关闭。新手文档给出安装、零凭据、真实模型、关闭及首个错误的修复方法。示例必须使用可执行字面值或明确的配置来源。

| 实例方法 | 宿主提供 | 内核保证 |
|---|---|---|
| `runTask` | 文本，可选附件、会话标识、调用级取消信号 | 只新建任务，自动选模型、上下文和已授权工具。重复使用已有会话标识时明确拒绝 |
| `close` | 通常无参数 | 幂等停止、清空待处理写入、关闭自有资源，报告必要收尾失败 |
| `capabilities` | 无 | 返回只读摘要，区分模拟、真实已配置、实际探测、不可用。不得为查询自动付费或产生业务写入 |
| `resume` | 会话编号、补充文本、可选参数 | 延续已有历史。找不到、被占用、处于待审批时分别返回可操作结果 |
| `resumeSuspended` | 会话编号、与待办绑定的决策 | 内部核验身份、版本、请求及有效期。模型不能代宿主确认 |
| `cancel` | 明确的目标会话与取消原因 | 多会话时不得默认全停。实例关闭统一取消由 close 负责。旧位置参数按 SDK-06 迁移 |

**本轮验收**　首跑仅一条包导入，显式创建内核以外的对象数为零，普通业务方手写端口实现数为零。普通调用只需 create、runTask、close。字符串入口的返回值不能提示内部句柄。并行创建两个不同目录的内核，关闭其一后另一个继续可用。完整类隐藏 public 构造器随 SDK-06 验收。

## SDK-02　让默认配置覆盖普通需求 · P0

### SDK-02 代码结构与落地顺序

**结构**　[AttestKernelInput](../../../src/kernel/bootstrap/attestKernelTypes/attestKernelInput.ts) 是输入边界。[AttestConfigInput.resolve](../../../src/kernel/bootstrap/attestConfigInput.ts) 负责归一，[ConfigSnapshotComposer](../../../src/kernel/composition/configSnapshotComposer.ts) 冻结一次，[装配器](../../../src/kernel/bootstrap/attestKernelAssembler.ts) 消费快照。存储实例归创建它的一方。

1. 在 [SDK 配置用例](../../../tests/fixtures/sdk-consumer/config.mjs) 为每种旧行为取样。先写两个创建分支的参数对应表，区分真正省略与显式非法输入。
2. 依次补 storage、审批、事件三个最小选择。新字段类型从既有切片导出窄视图。解析时先判断冲突及信任来源，再进入唯一校验器。工厂只消费已解析结果。
3. 持久化路径绑定可信工作区和租户。开始监听之前完成参数检查。创建中途失败按逆序释放，外部对象不代关。
4. 校验默认、覆盖、错误路径及跨实例关闭。对照旧路径的启动摘要、实际后端和权限，三者都一致才迁移下一组。

### SDK-02 本轮接口与执行设计

| 宿主写法 | 创建结果 | 内部责任 |
|---|---|---|
| `create()`、`create({ model, config, ... })` | 保留原实例 | 旧输入继续由 AttestConfigInput 处理，不隐式接管宿主的对象 |
| `create('mock', { storage: 'sqlite' })` 或 `create({ storage: 'sqlite' })` | 六个任务方法 | 省略模型时使用演示模型。storage 取 memory、jsonl 或 sqlite，内核负责打开及收尾 |
| `create('deepseek', { onEvent, onApproval })` | 同上 | 进度只转发会话编号、事件类型、序号和脱敏后的文本。授权回调只决定本次请求 |
| `create({ integrations: { model, storage } })` | 同上 | 宿主提供的真实实现沿用原端口约束。与同名快捷字段同时配置则拒绝 |

1. 启动层检查任务专用键，拒绝与旧配置袋混用。先校验字段归属，再转换到原输入。普通参数不接收整份 config。策略只暴露已有预算、隔离、审批超时处理和强制审计。外部能力逐项选用。
2. 组合层在同一个启动环境中解析一次工作目录。持久存储按工作区真实路径和受信租户划分目录，保存在用户会话目录下。服务端为不同租户分配独立工作区，不能把请求正文直接当作目录或租户标识。
3. 存储安装器检查目录与后端，发现不可用立即终止。启动后续步骤失败时释放已打开的自有资源。正常关闭时先停止任务和宿主服务，再关闭内核打开的存储。
4. 事件与文本增量共用一个实例级观察者，回调错误只记录类别。回执与策略观察者保留原有失败语义。审批只有明确允许才能继续，挂起使用原请求绑定和恢复检查。
5. 通过包外消费者覆盖新旧形式、非法组合、同目录重启、切换工作区、拒绝与挂起、脱敏及资源归属。回退时撤回新输入分支并保留已写会话，禁止手工变换存档格式。

**用户故事**　我只想选择模型、项目目录和是否保存进度。责任方为配置与组合层，依赖 SDK-01 的输入快照。

**本轮代码归属与审查记录**

| 归属 | 本轮行为及检查重点 |
|---|---|
| [选项](../../../src/kernel/bootstrap/attestKernelTypes/attestTaskOptions.ts)、[对象签名](../../../src/kernel/bootstrap/attestKernelTypes/attestTaskSettings.ts)、[解析](../../../src/kernel/bootstrap/taskSetup.ts) | 区分旧字段和新选项。配置两个存储来源或两个步数上限会报错。负数或零美元不能按旧配置解释成无上限。厂商和 MCP 声明先进入已有分段校验 |
| [装配](../../../src/kernel/bootstrap/attestKernelAssembler.ts)、[存储](../../../src/kernel/adapters/storage/install/sessionStorageInstaller.ts)、[关停](../../../src/kernel/bootstrap/kernelShutdown.ts) | 真实路径和租户共同划分内核管理的会话范围。校验目录、写入能力与 SQLite 表结构。创建失败和关闭均只释放自有资源。强制审计失败不能被后续签证成功覆盖 |
| [事件](../../../src/kernel/bootstrap/attestKernelEventPorts/taskProgress.ts)、[审批](../../../src/kernel/bootstrap/taskApproval.ts) | 进度不转发原始事件载荷。按完整行处理跨片段文本。审批回调拿到独立请求副本。非法值或异常拒绝，挂起复用原有请求绑定 |
| [调用说明](../../API.md)、[场景用例](../../../tests/contract/sdkTaskOptions.test.ts)、[包外反例](../../../tests/fixtures/sdk-consumer/quickstart.mjs) | 2027-01-01 实测 8 项全部通过：jsonl / sqlite 新实例续跑与跨工作区、租户隔离；持久化不可用拒绝创建；非法组合统一报 `CONFIG_ERROR`；强制审计未确认不成功收口；宿主存储不代关；进度脱敏且通知异常不影响结果；审批挂起后重启拒绝、重复决定被拒。真实候选包级验证见 [07 §7](07-acceptance.md) |

日常字段和明确选用的高级字段全部从 create 一次传入。下表是产品边界，具体支持的选项以 API 说明为准。

| 字段 | 含义和最短用法 | 省略与出错 |
|---|---|---|
| `model` | 沿用厂商或厂商及型号字符串。自定义提供商见 SDK-04 | 省略沿用模拟模型并显著标识。显式真实模型缺凭据、未知型号配置或调用失败时严禁切回模拟 |
| `workspaceRoot` | 指定工作目录 | 单目录本地沿用当前目录。服务端由可信宿主解析租户目录，多租户缺少明确绑定时拒绝访问项目 |
| `storage` | 选择 memory、jsonl 或 sqlite，无需 new | 省略沿用内存。显式选择持久化后失败就报错，不能降为内存。会话持久化和回执持久化分别说明 |
| `onEvent` | 接收有序、脱敏的进度与增量文本 | 省略仍可拿到最终结果。通知失败有界处理且记录。不能用此回调承担强制审计 |
| `onApproval` | 可信宿主决定本次授权，支持拒绝或挂起 | 省略默认拒绝。回调异常或答复非法均不放行，审批通过后仍须执行策略和沙箱检查 |
| `policy` | 可选，使用已有字段的窄视图，覆盖预算、隔离底线、审批等待以及强制审计 | 不允许普通配置关闭组织硬限制。不可把外部输入直接扩展进配置 |
| `features` | 可选，声明启用的回执、长期记忆、验证、工作台、协议服务等具体能力 | 默认不额外启用监听、上传、付费或自动执行。每项有独立声明及使用方 |
| `integrations` | 可选，仅供已有模型网关、自定义工具、存储或组织服务等真实替换场景 | 只接受明确定义的贡献或回调。不得把整个 Runtime、容器、任意配置字典交给宿主 |

1. 对 [AttestConfigInput](../../../src/kernel/bootstrap/attestConfigInput.ts) 的每个现有键建立旧键、唯一新归属、读取者、默认、来源、风险、迁移用例。先迁高频路径，所有 16 个旧字段必须归类，详见 SDK-06。
2. 扩展已有输入解析与配置切片。新输入映射为内部既有配置，配置优先级和默认值只实现一次。保留显式主机、文件、环境及默认值的来源摘要，隐藏密钥和授权令牌。转接期间新旧写法冲突要指明两个字段，禁止偷偷择一。
3. 模型选择复用 [ModelShortcutResolver](../../../src/kernel/bootstrap/modelShortcut/modelShortcutResolver.ts)，启动层读取凭据。缺失时仅说明缺哪个变量、所选提供商和纠正方式。主机传入的配置不得被工作区覆盖为更宽权限。
4. 存储在现有装配层按声明创建，推导唯一工作区及存储作用域。持久存储不可写、版本不兼容、作用域不明均明确失败。创建一半失败，按逆序释放已打开的资源。
5. 为每个选项验证缺省、显式、冲突、非法、未授权、关闭、跨实例隔离及文档一致性。避免把 110 个现有字段原样搬进 features。每个新增字段须有一处真实使用、配置说明和失败用例。

**验收**　模拟无需 Key，真实模型只需一个模型字段及外部凭据。保存会话只再选一个存储值。无须导入任何模型、沙箱、审批、存储类。关闭再开后能续跑同目录会话，切换目录后不可见。显式持久化失败时不返回“已保存”。

## SDK-03　一个结果就能决定下一步 · P0

### SDK-03 代码结构与落地顺序

**本轮实现范围**　不增加根导出和第七个方法。普通调用仍然只用创建、运行和关闭。旧实例保留 AgentResult 和异常约定。任务实例的三个执行方法共享同一份结果类型。按以下顺序实施。

1. **先固定边界。** 在 `tests/unit/deliveryReport.test.ts` 对照交付规则，在 `tests/contract/sdkTaskResult.test.ts` 通过包入口验证五态、同会话恢复和重复决定。分别覆盖保存、必需审计、模拟模型、取消和未决效果。失败时禁止为了补全结果再次派发工具。
2. **保留本轮事实。** 在 `core/agent.ts` 的现有收尾点取得最终保存结论、用量和同一把会话锁内的未决效果。只给任务装配注入异常转换。任务登记前的错误保留拒绝语义，进入执行后按实际情况返回失败或取消。读取历史不能代替本轮失败事实。
3. **统一判定。** 由 `bootstrap/kernelTaskRunner.ts` 在自动签证后调用 `taskResult.ts`。只对本轮变更检查计划、版本和审查范围，取 `DeliveryReport.of` 的判定与原因。缺失证据、版本变化、模拟模型、强制签证未确认均不放行。执行状态与可交付性分别展示。
4. **限制输出。** `attestKernelTypes/attestTaskResult.ts` 声明只读结果。只保存冻结的事件元数据，普通 JSON 不包含全量事件、工具原参、异常链或恢复令牌。受信宿主仍能显式读取待办目标和令牌。错误有机读码、可否重试和建议动作。进入执行后的错误不指示自动重发。
5. **重连。** `resume(id, { afterSeq, limit })` 为纯读取，校验会话与组织，按存储中已有的序号分页，缺号的旧事件不伪造序号。只从已提交页推进游标。实时通知将临时文本和现场事件分开标记。取消与审批仍走已有的会话占位和恢复门禁。
6. **兼容和验收。** 用同一个结果处理函数消费三种调用。验证重连不派发模型、不读其他会话、不输出工具正文。保留旧实例与六个方法的消费者夹具，复核 API 签名差异后更新快照。

**结构**　[AgentResult](../../../src/contracts/ports/runtime/agent/agentResult.ts) 是执行事实，[WorkflowCompletion](../../../src/foundation/workflowCompletion.ts) 保持唯一交付判据，[DeliveryReport.of](../../../src/kernel/bootstrap/deliveryReport.ts) 给出原因。展示投影放在启动层，无权重写事件或继续执行。

1. 从已结束、已挂起、已取消、失败和待对账五组真实结果固定夹具，覆盖同时出现多个原因时的优先级。
2. 在已有交付投影旁增加结果转换，接收本轮结果和交付要求。先保留全部原因，再选择主状态，最后输出安全字段。三种调用只经过一次转换。
3. 对错误保留原机读码和会话身份。已完成动作不得因转换失败被重复派发。历史结果与当前可交付分开显示。
4. 在 [deliveryReport.test.ts](../../../tests/unit/deliveryReport.test.ts) 核对同一事实的 SDK、工作流与协议视图。迁移期对照旧字段不丢失，任一冲突标为不可交付。

**差距**　当前 [AgentResult](../../../src/contracts/ports/runtime/agent/agentResult.ts) 分散提供文本、挂起、取消、持久化、验证、审查、待对账操作及证书状态。单看 finalText 容易误判。已有 [DeliveryReport](../../../src/kernel/bootstrap/deliveryReport.ts) 与 [WorkflowCompletion](../../../src/foundation/workflowCompletion.ts) 可复用。

1. 给 runTask、resume、resumeSuspended 提供同一只读结果投影。最少显示 sessionId、status、finalText、deliverable、reasons、persistence、usage。按需包含待办和证据引用，默认不复制整条历史或密钥。
2. 按下表合并状态。保留全部原因及原始事件顺序。优先判断结果不确定的副作用，再判断中断和执行结论。恢复后重新判定，旧交付结果不能授权新版本。
3. 只由现有完成判据计算交付资格，绑定当前工作区、验收计划、验证结果和审查要求。普通问答无工程交付约定时 deliverable 取 null，模拟模型永远不得给出真实可交付结论。
4. 创建失败、非法调用、关闭后调用以稳定错误码拒绝。已进入任务且已有部分效果时返回可追溯的失败状态或含 sessionId 的错误，不能丢失待对账记录。错误至少有 code、message、retryable、nextAction，并保留既有 AttestError 内部错误链。上层无需 instanceof 内部类。
5. 支持按 sessionId 重连事件、取消指定会话和继续审批。事件以已提交 seq 重放。文本增量与持久事件分开标识，不把未提交增量算作落盘。高频通知有界，断开不撤销已执行动作。

| 拟议 status，按优先级 | 宿主动作 | 必测边界 |
|---|---|---|
| needs_reconciliation | 核对已发生的外部效果，禁自动重发 | 执行应答丢失、保存未完成，不能因用户取消抹掉待核项 |
| waiting | 只展示授权范围内的待办，收到决定后续跑 | 同一决定重复投递仅消费一次，过期重新申请 |
| cancelled | 展示取消原因与已完成部分 | 取消后不得开始新副作用 |
| failed | 区分权限、预算、模型、存储、审计等原因 | 有文本但必要步骤失败时仍失败 |
| completed | 显示答案。工程变更另看 deliverable | 测试未跑、证据过期、审查未过、截断均不得自动交付 |

**验收**　用同一宿主函数处理三种运行入口。将上述五态与有无文本、必需审计成功或失败、持久化成功或失败交叉构造有效组合。比较最终投影和底层判定，错误交付数为零。禁止宿主再拼装第二套完成规则。

## SDK-04　高级需求只描述业务意图 · P0

**本轮落地界限**　任务实例已带 `session` 组（view / forkPoints / fork / classify / steer / preview / restore），关闭后各操作报 `NOT_READY`，详见 [API](../../API.md#会话业务组)。`delivery`、`audit`、`operations` 三组与十类示例迁移仍待开发。

### SDK-04 代码结构与落地顺序

**结构**　[AttestKernel](../../../src/kernel/bootstrap/attestKernel.ts) 持有按实例创建的业务操作。会话转给组合 Agent，交付转给 [VerificationPlanRunner](../../../src/kernel/composition/verificationPlanRunner.ts)，审计转给 [AuditPacks](../../../src/kernel/receipts/auditPack/auditPacks.ts)，运维由原有协议和关停对象响应。只传业务参数与只读结果。

1. 先迁 session 的预览、恢复和分叉。以原版本和目标身份为输入，返回预览标识，确认时按同一实例的策略复查。
2. 再迁 delivery、audit。统一使用每个会话的计划、批准记录与签发材料，导出必须等待必要观察者完成。
3. 最后迁服务与维护。只在显式要求时装配对应子模块。离线复核场景在启动层选择最小依赖图，沿用同一验证实现。
4. 用真实包外示例逐组证明不再导入低层类。关闭后组操作均不得重开服务。失败后保留未迁消费者的原始方式。

**用户故事**　从简单问答升级成 IDE、内部服务或审计宿主，不需要重新学习一批类。组合层统筹，各模块保留执行职责。依赖 SDK-01～03。

### 宿主能看到什么

| 可选业务组 | 各操作必须落到的行为 | 明确收回的责任 |
|---|---|---|
| `kernel.session` | view 查看历史、fork 指定或默认分叉点、steer 补充要求、preview 与 restore 两阶段恢复 | 编号、游标、文件快照、加锁、撤销过期确认、同步检索索引 |
| `kernel.delivery` | plan 生成验证计划、check 按授权执行、review 审查、reconcile 核对不确定结果 | 验证预算、检查覆盖、证据失效、工作树变动检测。交付结论直接随结果返回 |
| `kernel.audit` | export 按明确格式导出、verify 用宿主独立信任材料复核、certificate 查证书 | 队列冲刷、摘要、签发、锚定与证据组合。不得把私钥、可写链或签名服务句柄传出 |
| `kernel.operations` | diagnostics 诊断、maintain 受控维护、workflow 执行具名工作流、routines 管理显式计划、services 查询服务状态 | 启停服务、端口绑定、内部模型路由、插件生命周期和关停报告。不得提供 runInternal 或任意名称调用 |

1. 按上表先做已有能力的迁移，不增加第二个工作流引擎。每组用当前模块实例的窄、只读投影，生命周期从属于 kernel。宿主无须单独 new、start、dispose 任一组。禁止将组对象作为任意工具直接交给模型。
2. 常规流式接入只传 onEvent。需要审批时传 onApproval，仅显示经脱敏的动作、对象、影响和待办标识。宿主返回允许本次、拒绝或稍后决定。高级参数变更仍须重新校验并再走授权，不能沿用旧许可。
3. 内置协议、审计、工作台经 features 显式选择，策略在 policy 描述。MCP 客户端与服务端分开启用，默认均不监听。服务地址、实际隔离、令牌过期时间等安全摘要通过 capabilities 或 services 返回，访问凭据只经受信通道交付。
4. 外部自定义工具只提交名称、用途、输入约束、副作用声明和业务回调。接入已有工具贡献、审批、沙箱、结果配对及审计。工具缺少必需声明时拒绝登记。已有业务服务可提供模型调用、存储或审计的必要实现，使用上下文推导参数类型，不能要求普通宿主实现空方法。
5. 对模型网关先支持预设与端点配置，确有非标准协议再传类型化调用回调。存储同理，只有业务自有后端才需要实现持久化语义。内核可以隐藏类名，不能替宿主猜测授权、外部写入结果或信任根。
6. 独立取证需要离线模式。目标为 `create({ features: { offlineAudit: true } })`，只创建验证能力，不加载模型、工作区工具、监听器或信任包内自带根。独立 CLI 继续能在没有运行时实例的接收端复核，不要求把签发方服务部署给复核方。

**拟议高级用法**　下面的界面通过注入的 host 交互。host 表示接入者已有应用，不是新 SDK。此段是合同示意，例中租户和决定必须由宿主验证。

```js
import { AttestKernel } from '@attestkern/kernel';

const kernel = await AttestKernel.create({
  model: 'deepseek',
  workspaceRoot: host.authorizedWorkspace,
  storage: 'sqlite',
  onEvent: event => host.render(event),
  onApproval: request => host.askUser(request),
  features: { receipts: { persist: true } },
});
try {
  const result = await kernel.runTask(host.prompt, { signal: host.signal });
  if (result.status === 'waiting') await host.showPending(result.pendingRequests);
  if (result.deliverable === true) await host.showVerifiedChange(result);
  await host.showResult(result);
} finally {
  await kernel.close();
}
```

**验收**　将今天的 embed、headless、ci、workbench、web、模型快捷、取证包、会话租约、工作流对账和旧检查点迁移十类示例全部改写为单导入。扩展缺少依赖时给出哪一项不可用、影响什么、如何纠正。普通问答中不应启动重服务。浏览器端只消费宿主提供的协议和投影数据，不把 Node 内核打进前端包。

## SDK-05　首跑和长期使用都能独立完成 · P0

### SDK-05 代码结构与落地顺序

**结构**　[README](../../../README.md) 保存首跑片段，[examples](../../../examples) 提供可执行场景，[sdkPackage.test.ts](../../../tests/contract/sdkPackage.test.ts) 管理包外环境。运行时断言与声明编译分别取证。

1. 给每个示例登记目标输入、预期输出、是否付费、必需后端和关停要求。把基础路径和可选真实服务分开。
2. 抽取 README 的独立代码块到工程外消费者，不向源码目录回退。零凭据样例可直接执行，厂商示例未授权时只校验类型与配置拒绝。
3. 同一示例对链接开发包和真实候选包分别运行。逐一检查退出码、模拟标志、输出、泄露的句柄和二次关闭。
4. 将首次失败位置映射回原文行。示例漂移时先修内容或实际入口，禁止在测试里补变量。

**责任方**　文档与包外契约测试维护者。依赖 SDK-01，先按现有 API 修首跑，再随 SDK-02～04 更新示例。

1. 修正 README 未声明的 model。第一屏只用无凭据模拟任务，输出明确注明模拟。第二屏展示模型预设、所需环境变量名、调用成本提示和失败处理。不要以“改完项目”为模拟示例的成功条件。
2. 每个示例产生一条可判断的结果，如收到回答、恢复原 sessionId、审批被拒且文件未改、审计包被独立复核。所有示例在失败后也关闭内核。删除教学路径对自动放行及无隔离组合的依赖。
3. 按用户意图提供问答、流式、项目修改、等待审批、长期服务、独立审计六个入口。每个入口只新增一个概念，先解释省略项的真实后果，再链接详细配置。文档站与 README 从同一已验证片段生成或按字节比对。
4. 在 [SDK 包外测试](../../../tests/contract/sdkPackage.test.ts) 外加 README 代码块执行。安装实际候选包后在无源码、无全局依赖目录运行。JavaScript 校验输出及资源，TypeScript 严格模式校验推导、必填字段与错误输入。示例变化时检查声明和实际运行一致。
5. 从未接触项目的开发者中招募至少 10 人，每人只看公开文档。记录安装完成到首个模拟响应、凭据已准备到首次真实响应、接入中断恢复的时间、错误次数和求助次数。按预先分配的不同任务交替体验本项目和参照 SDK，保留失败与超时，单报外部网络和模型等待。

**追平**　全部示例包外通过，首个真实调用业务代码不超过 10 个非空行，至少 9/10 人在 5 分钟内无帮助完成。**超越**　同人配对任务中首次成功时间中位数相对选定参照降低至少 25%，错误率不升，复杂接入也无需第二个包入口。10 人仅作试点，扩大样本、报告配对区间再下结论。

## SDK-06　迁移现有 60 个根名称和 12 个子路径 · P0

### SDK-06 代码结构与落地顺序

**结构**　[包导出](../../../package.json#L17)、[根导出](../../../src/index.ts)、[PublicSurface](../../../scripts/publicSurface.ts) 和 [API 快照](../../../scripts/api-golden.json) 共同定义可见契约。[迁移清单](08-exports.md)只记录旧身份和去向，不替代真实消费测试。

1. 先按模块路径、导入名、值或类型、消费者、实际调用归并。标明静态导入、运行时动态访问、只读前端和独立离线消费的不同验证方式。
2. 迁移版只新增已验证入口，保留原签名推导和行为。逐个转换示例及宿主，记录最早替代版本与明确移除版本。
3. 破坏性候选先验证数据可回退，再调整构造权限、移除旧出口、收紧精确的导出断言。独立编译旧包消费者和新接入者，核对预期失败名单。
4. 比对真正安装后的 JS、声明和文档。未迁业务路径阻止删除，保留既有发布物。

**风险**　直接删根导出会违反现有稳定承诺。单纯将示例改短又无法消除编辑器暴露和维护成本。分两次交付，第二次必须是清楚标识的破坏性版本。版本号及日期由发布负责人明确后登记。

### 输入迁移表

| 旧键 | 目标 | 失败保护 |
|---|---|---|
| workspaceRoot、model | 留同名字段，现有模型对象迁入 integrations.model | 模型名和回调不能同时指定 |
| providerPresets | integrations 下的受信厂商预设 | URL、模型、费率按原规则校验，秘密不写入配置 |
| storage | 日常同名枚举，自有存储进入 integrations.storage | 两种来源冲突拒绝，外部资源由创建方释放 |
| approvals | onApproval 或组织策略集成 | 没有明确授权时拒绝 |
| sandbox、minimumIsolation | 内部选择后端，最低能力进 policy，宿主自有后端走受信集成 | 实际隔离不达声明则禁用对应执行或拒绝启动 |
| riskAcknowledgement | 普通入口撤销，旧危险组合提示改用受限执行 | 不自动迁移成允许 |
| maxSteps | policy 中既有步数限制 | 保留原有 0 语义及组织上限 |
| config | 拆至所属模块的 policy、features、integrations 或内部实现 | 实际消费者逐项登记，未覆盖键阻止删除。不支持任意透传 |
| workbench、mcpServers、mcp、mcpServe | features 按工作台、客户端、服务端分别归属 | 服务端和客户端独立，不由客户端配置隐式开放端口 |
| telemetry、receipts | features 声明，外部投递器或签发方由 integrations 注入 | 遥测故障和强制审计故障分开处理 |

### 按提交顺序执行

1. 冻结旧版包、声明快照和[逐名清单](08-exports.md)。检索仓内静态、动态导入、类型导入、解构、文档代码块、CI 和独立脚本。让已知宿主给出真实消费清单。未知外部使用标为未知，禁止仅凭仓内零命中推断无人使用。
2. 在现有版本先交付单入口能力和迁移说明。原有稳定名称仅维持原合同，不建立新的 legacy 包或宽泛转发。旧用法标示对应替代、负责方及明确移除版本。老版消费者编译与运行必须保持通过。
3. 按“示例 → 仓内宿主 → 外部试点 → 声明”逐批迁移。代码迁移工具只自动处理能证明等价的静态导入，生成待核清单给动态调用、原始端口、自动审批、特殊存储和自建签发器。不得自动写宽松权限。
4. 迁移实例方法。`runTask(prompt, images, files, sessionId)` 和 `resume(id, prompt, images, files)` 改成命名参数。原 `cancel(reason, sessionId)` 迁移为指定会话取消。没有目标的旧全停调用需明确宿主意图。fork 与 forkAt 合并，回滚拆预览与确认，原始句柄转只读摘要或内部执行。
5. 在破坏性候选中缩减 [src/index.ts](../../../src/index.ts) 和 [package.json](../../../package.json) 的可导入代码入口。可保留 package.json 元数据。同步 [API 差异检查](../../../scripts/apiSurface.ts)、声明基线、包外反例、文档与 CHANGELOG。导出目标精确等于 AttestKernel，继续检查所有可达签名，不得靠忽略声明或关闭快照达成。
6. 对旧版和候选使用同一任务回放。比较审批、事件顺序、取消、费用、存储、证书与关闭行为。仅允许预先登记的展示差异。检查旧数据可读、回退是否需要备份。独立验收所有必须保留的消费场景，缺一项不发布破坏性版本。

**退出条件**　新包根运行时与声明都只见一个名称。12 个旧代码子路径按迁移计划退出。导出的声明不要求宿主跨内部路径导入。构造器不可直接调用。高级能力不依赖内部对象。任何真实宿主尚无替代时，延迟破坏性发布并保留已验证旧版本。不得把临时兼容层变成长期对外接口。

## 附表 A　现有类成员如何处理

以下按 [AttestKernel 源码](../../../src/kernel/bootstrap/attestKernel.ts)的 42 个公开名称逐项归组，同名重载只计一次。保留实现不等同于继续导出。旧能力如果无法等价投影，先登记消费方和行为差异，再决定切换版本。

| 当前字段或方法 | 目标使用方式 | 必须保留的行为 |
|---|---|---|
| create、constructor | 只保留 create，构造器内部化 | 启动失败清理、冻结配置、隔离实例 |
| workspaceRoot、model、storage、capabilities | capabilities() 给出安全摘要 | 模型和存储实际名称、作用域、能力就绪状态 |
| config、runtime、agent | 内部持有，禁止直接返回 | 生命周期仍由既有组合层负责 |
| workbench、mcp、mcpServe、serveA2a | features 启用，operations.services 查询 | 授权、独立角色、取消、启动失败清理 |
| receipts、certificatesDir、telemetry | audit 与 operations 的只读输出 | 冲刷、拒绝、导出位置权限及遥测投递结果 |
| verification、planVerification、deliveryReport | delivery 的计划、检查、审查、对账及结果中的交付字段 | 保留原计划版本和覆盖判定，禁止二次计算 |
| openRoutines | operations.routines | 真实启用、取消、归属和幂等关闭 |
| previewRollback、previewFiles、rollback、restoreFiles | session.preview 与 session.restore，明确目标为文件或联合恢复 | 原历史、恢复范围、用户确认及冲突保留 |
| sessionView、forkPoints、activeTurnId | session.view 的可选历史、分叉点和活动回合投影 | 只展示获授权的会话 |
| fork、forkAt | session.fork，指定来源和可选历史点 | 新身份、历史边界及正确作用域 |
| steer、classifyInterjection | session.steer，区分预判与实际发送 | 预判不提交，实际发送绑定活动回合 |
| runTask、resume、resumeSuspended、cancel | 直接调用同名方法，选项按命名传入 | 新建与恢复语义、挂起裁决、防重复、调用级取消 |
| certificate、exportAuditBundle、exportAat、exportDisclosurePack | audit.certificate 与 audit.export 的不同格式 | 全量、声明、选择披露三种格式不可混用 |
| diagnostics、shutdownReport、close | operations.diagnostics 提供运行或关停状态，close 直接调用 | 关闭后仍能读取末次关停报告，不再接受新任务 |

## 附表 B　减少调用参数的具体行为

| 拟议调用 | 必填参数 | 必须验证 |
|---|---|---|
| `AttestKernel.create()` | 无 | 模拟模式标识可见，无真实模型调用 |
| `AttestKernel.create({ model: 'deepseek' })` | 真实厂商预设 | 凭据由启动环境提供，缺失不自动改模型 |
| `kernel.runTask(text)` | 一段文本 | 生成并返回会话编号，默认不扩大授权 |
| `kernel.runTask(text, { files, images, signal })` | 文本，其他按需 | 调用方不再为了传最后一个参数补多个 undefined |
| `kernel.resume(id, text)` | 原会话、补充要求 | 延续原任务。保留显式空文本的崩溃恢复语义 |
| `kernel.resumeSuspended(id, decisions)` | 原会话、可信决定 | 待办由内核读取，决定仅匹配未消费项，不能由客户端替换整份状态 |
| `kernel.cancel(id, { reason: 'user' })` | 一个目标会话 | 取消信号到达正在等待的模型、工具和审批，其他会话不受影响 |
| `kernel.session.preview(id, { label })` | 会话与可选检查点 | 返回作用范围、冲突、是否需要人工处理及一次性确认引用 |
| `kernel.session.restore(id, { previewId })` | 通过用户核对的预览引用 | 绑定版本与作用域，变更后重新预览 |
| `kernel.audit.export({ sessionIds, format })` | 明确会话范围和证据格式 | 导出前冲刷，范围外会话不被连带导出 |
| `kernel.audit.verify(bundle, trust)` | 证据和独立信任材料 | 与独立验证结果一致，缺信任时明确缺项 |
| `kernel.close()` | 无 | 正常和异常分支都可调用，重复调用不重复关闭外部资源 |

**实现限制**　方法由 TypeScript 上下文推导参数与结果。需要保存类型的应用可从 AttestKernel 的方法获取参数类型或返回类型，不需要安装额外声明包。参数推导必须有字段说明、合法值和错误提示，不得把类型换成任意字典。公开面测试要检查生成的声明和运行时可访问成员，不能只对根导出计数。
