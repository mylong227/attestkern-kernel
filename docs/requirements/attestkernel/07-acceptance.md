# 07　开发顺序、验收用例与发布决策

[总需求](README.md) · [首要交付](01-single-entry.md) · [对外名称清单](08-exports.md)

本页是拟执行计划。除文末基线外，所有开发和验收均待实施。优先级表示风险及投入先后，不能据此自动启动付费模型、外部系统或生产发布。每次提交聚焦一个行为或一次结构迁移，保留原始失败和验证记录。

## 1　建议实施顺序

| 阶段 | 先后顺序及依赖 | 牵头与复核 | 允许进入下一阶段的证据 |
|---|---|---|---|
| A　保住现有调用 | SDK-06 清点和 SDK-05 首跑，IN-04 原有边界，EV-01、CT-01、PS-01、SA-01 先留基线 | SDK 牵头，宿主、评测、存储和安全复核 | 旧包消费者可重放，原示例失败有回归用例，旧数据和性能可比较 |
| B　首次单入口候选 | SDK-01、02、03，EX-01、02、SA-02，先覆盖不用任何高级模块的场景 | 启动层牵头，模型与审批复核 | 真实模型只需一个字段，取消和恢复可用，失败没有默认授权，旧消费者仍可运行 |
| C　全部对接场景 | SDK-04、05，EX-03、04，SA-03、04、05，PS-02、03，IN-01、02、03 的旧能力迁移 | SDK 与对应模块共同负责 | 十类示例迁移、旧方法替代、跨平台、协议、工作台、审计、回退都可验收 |
| D　受控破坏性切换 | SDK-06 剩余工作、IN-04、05，必须通过 A～C 的既有消费者清单 | 发布负责人和所有受影响宿主 | 旧入口处置已复核，候选只导出一个名字。升级失败可回到旧版本且不丢数据 |
| E　生产试点 | EV-02、03、04，PS-01 优化与 PS-05，CT-02、03、04、05，IN-03 | 评测、运维、上下文、真实业务维护者 | 独立验收、受控安全反例、性能对照、可追溯故障报告和明确支持范围 |
| F　扩大能力 | EX-05、PS-04、IN-01、02 的新增能力按真实需求排期 | 业务宿主与能力模块共同负责 | 多代理有收益证据，共享后端有真实接管演练。未达目标维持当前默认 |

A 的数据采集和 B 的包外样例可并行。C 的范围是让已有能力不再需要第二个入口。新增外部产品支持可留给 F。任何阶段的安全缺口、错误交付或数据丢失先处理。不得把等待多主机方案变成首跑改进的前置条件。

### 第一批可以直接拆分的任务

| 顺序 | 具体改动位置 | 操作与输出 | 单独完成判据 |
|---|---|---|---|
| 1 | [包外测试](../../../tests/contract/sdkPackage.test.ts)、README | 提取首个 JS 示例在空目录执行，固定未声明 model 的失败，再改为零凭据路径。增加真实模型分支 | 原失败先复现，修复后真实安装包首段退出 0，明确输出模拟状态 |
| 2 | [入口](../../../src/index.ts)、[快照工具](../../../scripts/apiSurface.ts) | 固定旧声明和现有消费例。针对候选增加允许名称、不可见内部成员及严格类型断言 | 旧基线通过，候选错误暴露能被检测，不能提前更新快照掩盖问题 |
| 3 | [创建输入](../../../src/kernel/bootstrap/attestKernelTypes/attestKernelInput.ts)、[解析](../../../src/kernel/bootstrap/attestConfigInput.ts) | 按 SDK-02 逐字段完成默认、冲突和来源映射。一个小变更先支持直接选存储 | 不导入存储类即可重启续跑，非法组合明确报错 |
| 4 | [装配](../../../src/kernel/bootstrap/attestKernelAssembler.ts)、[核心入口](../../../src/kernel/bootstrap/attestKernel.ts) | 布置不泄漏内部句柄的实例边界。保留既有装配与共享执行链 | 最短调用无需手写端口，关闭一次或两次均正确，实例互不污染 |
| 5 | [交付报告](../../../src/kernel/bootstrap/deliveryReport.ts)、[完成判断](../../../src/foundation/workflowCompletion.ts) | 输出统一状态、原因、是否可交付和是否需对账。复用既有判断 | 同任务从三个入口拿到等价结论，五种状态均有反例 |
| 6 | [审批恢复](../../../tests/integration/resumeKernel.test.ts)、[会话并发](../../../tests/unit/sessionResumeConcurrency.test.ts) | 接 onEvent、onApproval、指定会话取消，校验迟到事件处理 | 单独取消不会终止其他会话，重复决定不重复执行 |
| 7 | [宿主示例](../../../examples/host-integration/README.md)、[审计示例](../../../examples/audit-pack.mjs) | 迁移高级操作，逐个替换内部对象使用，输出缺失替代清单 | 所有示例单入口，服务资源回收，独立验收无必要行为变化 |
| 8 | [边界文档](../../BOUNDARY.md)、[发布流程](../../RELEASE.md) | 先提供可迁移版本。再准备独立破坏性候选和回退演练 | 每个下游已验证或有明确处置，候选运行时和类型均只导出 AttestKernel |

## 2　标准验收场景

每条用例要保留环境、输入版本、执行者、真实或模拟、预期、实际、退出码、证据位置和复核人。通过、失败、未运行、条件不适用要明确区分。下表均为预期。

| 编号与关联 | 准备及操作 | 必须观察 | 拒绝条件 |
|---|---|---|---|
| A01 SDK-01、SDK-05 | 空目录只安装候选包，在声明支持的 Node 上运行 README 首段 | 单一导入、模拟标识、有效回答、关闭后进程退出 | 依赖工作区源码、未声明变量、读取真实凭据或外发 |
| A02 SDK-02、EX-01 | 先缺凭据创建真实预设，再在受控环境提供凭据并重试 | 第一次明确错误，第二次能取得真实回答 | 静默使用模拟或泄露凭据 |
| A03 SDK-01、SDK-06、IN-04 | 用 JavaScript 枚举根导出，用严格 TypeScript 编译最小消费方和禁止导入的反例 | 迁移终版一个名称，旧内部路径不可导入，声明可推导 | 需要额外类型、深层模块、原始句柄或任意服务查找 |
| A04 SDK-02、SDK-04、PS-02 | 选 sqlite，等待审批后关闭并重开，批准一次后再交相同决定 | 重启能恢复，动作执行一次，重复决定拒绝 | 重启丢失待办、重复写、替换参数直接生效 |
| A05 SDK-03、SA-02 | 同时运行两会话，只取消其一，模拟迟到答复 | 目标停止，其余正常，已开始操作可核对 | 误停他人、取消后再次派发 |
| A06 SDK-04、IN-01 | 打开工作台和已配置协议端点，断线恢复后两次 close | 仅指定服务监听，重连完成，关闭后资源释放 | 未配置端点启动、重复事件或关闭后继续收请求 |
| A07 EV-01、EV-02、EV-03 | 固定失败题，向外部验收提交同一补丁，制造一次内核完成但检查失败 | 原因定位到具体步骤，外部失败保留 | 改评分器、删测试、隐去失败 |
| A08 EV-04、EX-02 | 一侧缺首轮，一侧缺价格，再补全两侧统计 | 缺失项不被填零，统计成功与准入分开 | 后一轮替代首轮、未知费用当免费 |
| A09 EX-01、EX-02 | 首模型中断，备选受预算或数据策略限制 | 原费用保留，未获准的备选不派发 | 多收、漏收、擅自切换提供商 |
| A10 EX-03、EX-04 | 跨包修改后改动另一依赖，或测试退出 0 却未发现用例 | 旧证据失效，重新确认范围 | 仅凭文本成功或历史记录交付 |
| A11 EX-05 | 两任务写同一文件，主任务取消其中之一 | 写入串行或隔离，交接可复核 | 无归属覆盖、遗漏子费用、直接复用子结论 |
| A12 CT-01、CT-02 | 多次压缩，中途撤回原意图，结束后分叉恢复 | 以最新有效要求执行，历史可重建 | 摘要编号替代语义校验、旧授权继续生效 |
| A13 CT-03、CT-04 | 同名会话分属两个工作区，更新文件及撤回记忆 | 查询只见本作用域有效内容 | 跨范围命中、旧索引替代最新文件 |
| A14 CT-05 | 固定步骤分别切换工具、权限与缓存状态 | 本地前缀和真实缓存账单分开 | 用估计命中冒充真实折扣 |
| A15 SA-01、SA-03 | 受控允许、拒绝、未知和缺隔离四组模拟动作 | 最终副作用与授权一致，保留每层裁决 | 任一未授权执行或正常请求全部被拦 |
| A16 SA-04、SA-05 | 两进程共写同一存档，独立复核完整和缺证明的两组材料 | 序列唯一，缺证明明确标识，任务结果另判 | 完整性等同于合规、跨机能力无证据 |
| A17 PS-01、PS-05 | 同机同版本分档测写入、完整回合、并发和关闭 | 分阶段分位数及读回一致性 | 通过跳过前缀验证提速、资源泄漏 |
| A18 PS-02、PS-03 | 业务已完成但响应丢失，预览回滚后用户再写文件 | 找回业务回执，旧预览不能覆盖新内容 | 重复操作、未经确认改写 |
| A19 PS-04 | 两宿主竞争同会话，主机失联后接管，旧主机恢复 | 一次有效执行权，旧提交被拒绝 | 两端同时提交、丢失已确认记录 |
| A20 IN-02 | 受信扩展升级中止，旧权限已撤回，重新启动 | 明确停用并保留恢复记录 | 自动启用已撤权版本 |
| A21 IN-03 | 模拟遥测端变慢与强制审计不可用 | 可分辨两种后果，定位首个失败步骤 | 必需观察失败仍交付，或敏感数据外发 |
| A22 IN-05 | 三平台安装同一候选，升级旧存档，执行退出和恢复 | 包、提交、原生文件、契约及回退证据对应 | 重新打包替代候选、只测源码或强行读不兼容数据 |

## 3　决策表

| 结论 | 必须满足 | 可以对外说明 |
|---|---|---|
| 能运行 | 安装、模拟或指定真实模型、正常关闭 | 已测平台和场景，注明模拟与真实 |
| 单入口可迁移 | A01～A06 及十类示例，所有旧消费者去向可追溯 | 已可只使用 AttestKernel，旧版兼容期限明确 |
| 单入口正式完成 | 唯一具名导出、旧路径退出、无内部句柄依赖，受影响功能和升级回退通过 | 新版本只需一个入口 |
| 受控试点 | 所有已启用功能通过对应安全、完整性、恢复和真实任务验收 | 适用范围、限制和残余风险 |
| 同条件追平或超越 | EV-04 证据、独立复核、范围相同，安全和质量硬限制全部通过 | 只陈述样本、模型、版本和指标覆盖的结论 |
| 结论不足 | 缺采样、缺真实权限、缺参照、环境不一致或区间过宽 | 陈述已验证事实和缺口，不做行业排名 |

未经授权执行、审计必要环节被跳过、费用硬上限失守、未确认覆盖用户文件、错误交付、重复业务效果、跨范围暴露均为阻断项。性能或易用性收益不能抵消它们。

## 4　实施单与证据模板

每个编号建立一条实施单，填写当前版本、目标用户、边界、依赖编号、责任岗位、改动入口、兼容影响、最小失败用例、预期成功与反例、性能预算、失败处置、回退版本、交付物和验收人。未有真实工期和人员承诺，本计划以验收条件排顺序。

每轮报告至少列出任务编号、执行组、模型版本、源提交、包摘要、工具清单版本、样本摘要、尝试序号、起止时间、真实退出码、外部判定、内部交付、费用及是否估算、最大内存、关键耗时、审批次数、待对账项、失败分类和脱敏材料位置。复用已有记录与 [paired 报告](../../../scripts/eval/lib/pairedEvaluation.ts)，不得另造互相冲突的通过标记。

## 5　改动前的基线复现与验证范围

基准为 Windows、Node v24.22.1、npm 11.19.1、develop 的 a23676dc。Node 和 npm.cmd 来自 C:\nvm4w\nodejs。package-lock.json 根版本 .67，已有 node_modules 隐藏锁根版本 .66，均为格式 3。同一提交已验证顶层依赖可解析，没有重新安装。临时目录和缓存位于工程外。以下是已观察结果，含此前同提交记录，不能代替候选包终验。

**环境差异**　§7 的复核在另一套 Windows 工具链上完成：Node v24.24.0、npm 12.2.3（均高于本节与 §6 记录的版本）。两者都落在 README 声明的 24 LTS 范围内，但计时类结果（stress）不能跨机器比较。

| 执行内容 | 结果和退出码 |
|---|---|
| `npm.cmd ls --depth=0` | 0，顶层可解析 |
| `npm.cmd run arch:check && npm.cmd run api:check && npm.cmd run config:consumer:check && npm.cmd run impure:static:check` | 整链 0。核心具体依赖 0，13 个入口、601 个符号条目，90 个已迁字段有消费者 |
| `npm.cmd run redteam:check` | 0，固定检测指标与基线一致 |
| `npm.cmd test --` 加下列七个路径 | 0，40 项通过 |
| `Get-Content -Encoding UTF8 README.md` 取第 29～40 行传给 `node --input-type=module` | 1，model 未声明。工程外去掉此字段使用本地 dist 的模拟对照退出 0 |
| 原始记忆和压缩串联命令，见下 | 整链 1，记忆步骤 0，mixed 因旧路径退出 1，原 long-mid 未执行 |
| 工程外 .mts 对照 | 修正定位与装配导入。缓存目录中 .ts 副本的 Node 语法检查退出 1，改用明确模块格式 .mts 后语法、mixed、long-mid 串联 0。仅作 CT-01 的候选证据 |

七个测试路径为 `tests/contract/receiptIndependentVerify.test.ts`、`tests/integration/resumeKernel.test.ts`、`tests/unit/checkpointRecoverySafety.test.ts`、`tests/unit/sessionResumeConcurrency.test.ts`、`tests/contract/interruptResume.test.ts`、`tests/integration/batchDeliveryRecovery.test.ts`、`tests/contract/receiptChain.test.ts`。

原始评测按下列顺序执行。`$cacheRoot` 指向已创建的工程外缓存，使用现有 dist，未重建源码。

```powershell
node scripts/eval/longMemRun.ts --k 5 --out "$cacheRoot\longmem.json" &&
node scripts/eval/compactionFidelity.ts --profile mixed --rounds 60 --max-tokens 3000 --keep-recent 6 --out "$cacheRoot\mixed.json" &&
node scripts/eval/compactionFidelity.ts --profile long-mid --rounds 60 --max-tokens 3000 --keep-recent 6 --out "$cacheRoot\long-mid.json"
```

SQLite 和双进程基线对照均用 `node --experimental-transform-types` 运行工程外脚本，文件版、内存版和双进程三个命令各退出 0。详细条件见 PS-01、SA-05。未跑全量 verify、真实收费模型横评、三平台候选安装、外部编辑器联调或多主机演练。

## 6　SDK-01 兼容入口验收记录

使用上节相同的 Windows、Node、npm 和已有依赖。工作区基于 `a23676dc`，变更未发布。先验证旧版，再改动源码。以下结果只覆盖 SDK-01 兼容阶段，不代表 A01～A22 全部通过。

| 观察点 | 证据 |
|---|---|
| 改前 | 原包外契约与同会话竞争测试 9 项通过。加入新消费者后原声明拒绝字符串参数，首轮新测试退出 1 |
| 项目内兼容 | `npm.cmd run typecheck:tests` 退出 0。保留对象参数内联回调的类型推导与原有 `Parameters`、`ReturnType`。未修改旧用例的判断标准 |
| 新任务接口 | [严格类型和运行态消费者](../../../tests/fixtures/sdk-consumer/tasks.mts)同时检查类型与实际对象的六项操作、可解构、重复编号、续接缺失、挂起决策、同名争用、延迟信号、定向取消、跨实例隔离及重复关闭 |
| JavaScript | [离线首跑](../../../tests/fixtures/sdk-consumer/quickstart.mjs)验证缺少厂商密钥或非法参数时不应模拟成功。空模型在严格类型消费者中单独验证。真实服务未发起推理请求 |
| 内部复用 | [执行中取消](../../../tests/unit/sessionResumeConcurrency.test.ts)验证信号传到正在运行的模型且执行后清理。会话恢复、审批准入、签证和已有调用均保留原断言 |
| 原有门禁 | `npm.cmd run verify:static && npm.cmd run config:consumer:check && npm.cmd run impure:static:check` 整链退出 0。原有覆盖率豁免仅同步所在行，未新增豁免或提高预算 |
| 公开面 | `npm.cmd run api:check` 退出 0。13 个包入口，601 个具名导出条目，根入口 60 个名称不变。完整实例仍有 42 个公开名称。本轮收窄的是字符串入口返回值 |

复现时将 `$cacheRoot` 指向已建好的工程外缓存目录。以下整链退出 0，7 个文件共 37 项测试通过。构建已核对 13 个显式导出目标和 24 个默认数据引用，`node scripts/exportsClosure.ts` 另行执行退出 0。打包复用刚刚测过的 dist，避免 prepack 再次构建。以下包外契约在测试期间使用目录链接。实际压缩包另在空项目验证。

```powershell
npm.cmd run build &&
npm.cmd test -- tests/contract/sdkPackage.test.ts tests/unit/sessionResumeConcurrency.test.ts tests/integration/resumeKernel.test.ts tests/contract/interruptResume.test.ts tests/contract/certificateStorageRoot.test.ts tests/coverage/wave2/assembly-memory/attestKernel.coverage.test.ts tests/unit/turnCancellation.test.ts &&
npm.cmd pack --ignore-scripts --silent --pack-destination $cacheRoot
```

### 工程外安装验证

本次本地候选文件为 `attestkern-kernel-0.1.0-alpha.67.tgz`，SHA-256 为 `c80737d11fe654d7b5af4edbb391f770a8e55ea52b4a883166330c1fb7b6dc06`。版本号沿用工作区，不能用线上同名版本代替本地文件。

1. 在工程外准备空项目，运行 `npm.cmd install --omit=optional --no-audit --no-fund --ignore-scripts <候选包绝对路径>`。这次使用 `--prefix` 指定空项目，共安装 18 个包。核对解析路径是空项目的 `node_modules/@attestkern/kernel/dist/index.js`，未链接源码目录。
2. 将 [tasks.mts](../../../tests/fixtures/sdk-consumer/tasks.mts)、[quickstart.mjs](../../../tests/fixtures/sdk-consumer/quickstart.mjs) 和旧 [config.mjs](../../../tests/fixtures/sdk-consumer/config.mjs) 复制到项目。复用工程的 TypeScript 与 Node 类型检查工具，运行 `tsc --noEmit --strict --exactOptionalPropertyTypes --module NodeNext --target ES2023 --typeRoots <工程的 node_modules/@types> --types node tasks.mts`。包声明从已安装候选读取。
3. 直接取安装包 README 和 API 文档的首个 JavaScript 代码块，各保存为独立的 `.mjs` 并用 Node 运行。README 输出 `mock 任务完成（模拟模型适配器输出）`，API 示例成功续接。再用 Node 逐个运行三份消费者。安装、严格检查、两段示例和三份消费者整链退出 0。旧配置读数仍为 0、7、0。
4. 在两个不同的临时目录并行创建实例，分别创建同号会话。关闭第一个后，第二个继续用原编号执行并确认历史增加。独立检查退出 0。

**仍待验收**　真实付费推理、跨操作系统安装、完整 `npm run verify` 和破坏性迁移尚未验证。当前只承诺兼容入口的上述结果。

## 7　SDK-02 / SDK-03 验收记录

2027-01-01～02 在 Windows、Node v24.24.0、npm 12.2.3 上对 develop `d2ae65d3` 复核，并叠加 [09 执行清单](09-backlog.md) 批次一的收口改动。先按文档自述逐项核对，再实测。

| 观察点 | 证据 |
|---|---|
| SDK-02 场景用例 | [sdkTaskOptions.test.ts](../../../tests/contract/sdkTaskOptions.test.ts) 8 项通过：jsonl / sqlite 新实例续跑，其他工作区与租户 `NOT_FOUND`；持久化不可用拒绝创建、不回退内存；32 种非法快捷选项（含 3 种与 `requireAudit` 冲突的 receipts 组合）统一 `CONFIG_ERROR` 且不触发 getter；强制审计未确认时结果 `failed`、`close({ requireAudit: false })` 被拒；宿主存储不被代关；进度只含元数据与打码正文、通知异常不改变结果；审批挂起后重启以原命令拒绝，重复决定 `RESUME_INVALID`，工具未被调用 |
| SDK-03 场景用例 | [sdkTaskResult.test.ts](../../../tests/contract/sdkTaskResult.test.ts) 9 项通过：五态优先级、`afterSeq` 分页与游标、保存失败不冒充提交、关闭后与非法调用的稳定诊断、执行中取消保留会话且其他会话继续、跨会话与逆序记录 `STORAGE_CORRUPT`、竞争可重试而权限错误不可、强制签证失败不被后续成功清除、模型异常保留错误链且只派发一次。[deliveryReport.test.ts](../../../tests/unit/deliveryReport.test.ts) 8 项、[taskAdapters.test.ts](../../../tests/unit/taskAdapters.test.ts) 3 项通过 |
| 包外契约 | 先 `npm run build`，再跑 [sdkPackage.test.ts](../../../tests/contract/sdkPackage.test.ts) 7 项通过。本机 `dist/` 曾停在 2026-12-30、不含任何 SDK 文件，不先构建会得到 2 项假失败 |
| README 首段 | 工程外提取首个 `js` 代码块直接运行，输出 `completed 任务完成（模拟模型适配器输出）`，退出码 0 |
| 静态门禁 | typecheck、typecheck:tests、typecheck:scripts、boundary、arch、style、god、maturity、wiring、offpath、test:hygiene、drift、api、view、docs:config、docs:modules、config:consumer、impure:static 全部退出码 0 |
| 修复前完整 verify | `VERIFY_EXIT=1`：types、static、build、conformance（85 项）、mutation（16/16）通过；coverage 8768 项中 1 项失败，阈值未评估；stress 24 项中 1 项失败；surface 单独补跑通过 |
| 收口后完整 verify | `VERIFY_EXIT=0`，23 个阶段全部执行：types、static（9 项）、build、conformance（85 项，预期失败 0）、mutation（16/16）、coverage（1173 个文件全过，`Coverage summary` 无任何 `does not meet`，即全局 99/99/98/99 与各目录阈值全部达标，这是 SDK 新文件第一次通过阈值评估）、stress（9/9，200 步 11,840ms）、surface（7 项） |
| 候选包工程外安装 | `npm pack --ignore-scripts` 得 `attestkern-kernel-0.1.0-alpha.67.tgz`，SHA-256 `e72aa3687de55ee3e57262840dee8bcf65d067f39e6ca392a836510d34133ece`，10,154 个条目，含 taskSetup / taskResult / taskHistory。空项目 `npm install --omit=optional --no-audit --no-fund --ignore-scripts` 装入 18 个包；解析路径为空项目自己的 `node_modules/@attestkern/kernel/dist/index.js`，不是链接。严格 tsc 编译 `tasks.mts` 退出 0；`quickstart.mjs`、`tasks.mts` 通过，`config.mjs` 读数 0 / 7 / 0；已安装包内 README 首段输出 `completed 任务完成（模拟模型适配器输出）`、API 首段续接成功；两个工作目录并行实例关闭其一后另一个续接（13 → 18 事件） |

**修复的两处**　[memoryAndWorkerTools.coverage.test.ts](../../../tests/coverage/wave5/tools/memoryAndWorkerTools.coverage.test.ts) 夹具写死 `expiresAt: 2027-01-01`，到期后 recall 正确过滤导致失败；改为 `vi.useFakeTimers` 固定系统时间，期望值不变。`TaskAgent` 子类改为 `Agent` 构造参数 `hooks`（`AgentHooks`），由组合根注入；API 快照差异已逐行复核并记入 CHANGELOG。

**安装来源差异**　本机默认 registry 不可达，依赖改经 `--registry=https://registry.npmmirror.com` 解析；候选包本身来自本机 tarball，不经网络。镜像解析到的依赖版本可能与 package-lock 不同，跨机器复现时以 §6 的默认 registry 为准。

**stress 抖动**　[agentContext.stress.ts](../../../tests/stress/agentContext.stress.ts) 的「200 步 <15s」在同一代码、同一机器上四次实测 23.3s、27.4s、8.8s、11.8s，不是确定性回归；处置方式待 owner 决定，见 09 §2.3。

**仍待验收**　真实付费推理、跨操作系统安装、破坏性迁移。
