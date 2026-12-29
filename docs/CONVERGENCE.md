# 收敛基线

运行 `npm run drift:check` 查看当前实测值、上限和超限项。风险指标由 `defaults/convergence-budget.json` 管理，只降不升。源码、脚本与文档体量仅供观察，不参与失败判定或预算写回。旧版迁移台账与额度说明见 [ADR-005](adr/ADR-005-gates-tests-and-budget-migration.md)。

## 2026-12-28 第二十批结构优化

以 `540cd485` 为基线，完成 [CR-8](OPTIMIZATION_BACKLOG.md#随模块迁移推进)。[静态服务复核](STATIC_REVIEW.md#最后四个入口的迁移)的 4 个整类 I/O 例外清零。混合类静态 I/O 成员与可变静态字段的例外均保持 0。

### 第二十批改动与复核

- Wasm 线程入口注入引擎、端口和载荷。VM 执行完成后撤销定时器与异常监听，代码沙箱在失败和成功后均解绑消息监听。回归测试覆盖实例隔离、迟到回复和重复结算。
- 维护模块通过 `kernel-util` 的 `util/api/fileAccess.ts` 复用原子文件写入器，已在 [模块接口表](../scripts/lib/moduleInterfaces.ts) 登记实际消费者。进程 ID 和存活探针归登记实例，旧实例不得删除新进程接管的记录。维护子路径继续提供相同的 `ServeInstance` 入口。
- [覆盖率复核](adr/ADR-008-coverage-evidence.md#豁免与后续调整)撤销 33 条指令，保留项仅更新 13 个行号。总量上限从 316 收紧到 283。未改覆盖率阈值、测试超时或检查范围。
- 请求释放后的进度回调不再启动计时。MCP 远端连接在异步解析请求头前取得目标，避免一次连接混用前后两个地址。语言服务用同一张版本表区分首次打开和后续更新。

### 第二十批验证

Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.1.2、Vitest 5.1.2，设置 `VITEST_MAX_WORKERS=2`。原工程 `npm test -- <24 个相关测试文件>` 通过 322 项，`npm run typecheck:tests` 通过，退出码均为 0。

原工程 `npm run verify` 整链退出 0。协议一致性通过 75 项，16 个变异均被检出。覆盖率套件 1,115 个文件通过，8,114 项通过、3 项跳过，与基线跳过项一致。压力测试通过 24 项。13 个公开入口的 594 个符号和 2,450 条声明与快照一致。静态 I/O、混合类成员、可变静态字段的候选均为 0。

| 语句 | 分支 | 函数 | 行 |
| --- | --- | --- | --- |
| 47,422/47,720（99.37%） | 32,657/33,320（98.01%） | 9,034/9,122（99.03%） | 43,482/43,648（99.61%） |

分支和函数覆盖率仍接近门槛。[无豁免对照](adr/ADR-008-coverage-evidence.md#豁免与后续调整)使用基线副本，未计入本次原工程结果。

## 2026-12-28 第十九批结构优化

以 `origin/develop` 的 `9ff695c4` 为基线，完成 CR-3 剩余的测试迁移、分层验证和进程复用评估。

### 第十九批改动与复核

- 复核 60 个测试文件。[媒体测试](../tests/coverage/wave7/autonomy/media.coverage.test.ts)通过模拟 `sharp` 装载失败检查同一实例缓存失败、新实例重试。HTTP 测试保留真实 Node 服务并从请求、连接和响应事件验证断流。模型、MCP、LSP、Wasm、浏览器与子进程测试在协议和系统调用处提供输入。
- 运行时通过真实权限门禁、技能晋升和快照回滚检查装配。执行循环跑完一步再核对工具结果，监督器通过失败记录和可控时钟逐级恢复。审计轮转、JSONL 尾行修复、锁接管和目录记忆的竞争在文件读写边界复现，检查原件、锁与失败结果。
- 两种异常状态由内部协作者直接验证。[LockEntry](../src/foundation/concurrency/keyedReadWriteLock/lockEntry.ts)管理每个资源的等待队列，授予顺序、计数与释放仍由读写锁协作完成。[PluginWorkerRecovery](../src/kernel/plugin/worker/pluginWorkerRecovery.ts)为同一插件合并并发重启，保留退避、次数上限、停机和监督器缺失时的拒绝行为。另用真实 Worker 检查旧工具引用在停机后无法重新拉起进程。未增加 SDK 出口或生产测试开关。
- 可在仓库根运行 `node scripts/testWhiteBoxCheck.ts`。脚本根据测试工程的 TypeScript 声明核对断言暴露的成员、字符串下标和常见侦测或反射调用。命中 `src` 中的私有或受保护成员时退出 1。动态键、已丢失静态类型的对象仍需评审。相同脚本在基线提交的独立副本上检出 48 个文件共 103 处，退出 1。在本次原工程中为 0 处，退出 0。
- 按[原统计口径](#测试分层与双重类型断言)，双重断言累计从 1069 处降至 849 处，本批减少 106 处。内联对象从 117 降至 37，具名类型从 734 降至 708，紧接属性访问的从 71 降至 25。保留非法输入、协议边界和测试替身需要的类型转换，双重断言总数只用于观察。

### 第十九批验证

原工程使用 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.1.2、Vitest 5.1.2，设置 `VITEST_MAX_WORKERS=2`。

| 同机单次测量 | 文件 | 通过 | Vitest 耗时 | 退出码 |
| --- | ---: | ---: | ---: | ---: |
| `npm run test:fast` | 10 | 64 | 29.73 秒 | 0 |
| `npm run test:fast -- --shard=1/2` | 5 | 23 | 22.89 秒 | 0 |
| `npm run test:fast -- --shard=2/2` | 5 | 41 | 12.84 秒 | 0 |
| `npm run test:fast -- --no-isolate` | 10 | 64 | 6.81 秒 | 0 |

按文件名核对，两片交集为 0，并集与完整快测一致，复用进程时也覆盖相同文件。同机串行跑两片合计 35.73 秒。复用进程的这次快测耗时较短，但机器负载和缓存会影响单次测量，跨文件共享模块还可能影响模拟对象和全局状态。因此本地快测和完整验证都保留文件隔离，分片仅作为可并行运行时的选项。

- 第一轮原工程 `npm run verify` 中 1,115 个文件通过，8,093 项通过、3 项跳过，分支覆盖率 97.97%（32,593 / 33,265），低于 98%，整链退出 1。对比基线副本与当前工程相同的 60 个测试文件，两个局部覆盖率诊断的用例均通过，但只运行子集时全仓阈值未满足，均退出 1。
- 对照定位到检索词没有命中分类，导致执行提前返回。改用明确的工具分类验证 513 次查询前后的补入、延迟和超长输入。增加探测结果过期时的隔离拒绝、浏览器启动中关闭、订阅结束后迟到的关闭事件、签名核验周期和内存账本列表快照断言。补充后 `npm test --` 指定这 7 个测试文件，81 项通过，`npm run typecheck:tests` 通过，两者均退出 0。
- 补齐上述场景后，在原工程从头重跑完整 `npm run verify`，整链退出 0。1,115 个文件全部通过，8,098 项通过、3 项跳过，另有 24 项压力测试通过。75 项一致性检查、16 个变异测试、脚本类型检查和 13 个公开入口快照均通过。语句、分支、函数、行覆盖率分别为 99.37%、98.00%、99.01%、99.61%。分支覆盖 32,600 / 33,265，按本次分母刚好达到门槛。未降低阈值或新增覆盖率豁免。

## 2026-12-28 第十八批结构优化

以已推送到 `origin/develop` 的第十七批 `416a7b35` 为基线，本批复核 CR-3 [本地检索测试](../tests/coverage/wave7/autonomy/nativeSearch.coverage.test.ts)。只修改测试和文档。

### 第十八批改动与复核

- 原测试绕过 `setDocument`，拿同一份旧词项编号连续调用两次私有方法。实际清空后槽位已保存空文档，第二次清空没有旧词项可删。现在通过公开入口连续清空中间槽位，逐次核对文档数、词项总数、独有词的文档频率与逆文档频率，以及其余文档对共享词的命中结果。保留生产代码中防御内部数据缺失的分支，未新增覆盖率豁免。
- 依次清空、回填含重复词的文档、改变词频和恢复原文。每次用当前文档全量重建一份索引，对比词项计数、各词的文档频率、单词及组合查询的命中顺序和分数。空文档用例分别检查追加非空文档前后的结果，纠正原用例对平均长度为零时打分的描述。
- 沿用[语法树统计口径](#测试分层与双重类型断言)，该文件的双重类型断言从 1 处降至 0。全仓测试从 956 处降至 955 处，内联对象从 118 处降至 117 处，具名类型仍有 734 处，转换后紧接属性访问的仍有 71 处。下一步复核[媒体测试](../tests/coverage/wave7/autonomy/media.coverage.test.ts)中改写 `SharpImageResizer` 私有缓存来模拟依赖不可用的用例。

### 第十八批验证

- 原工程使用 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.1.2、Vitest 5.1.2。设置 `VITEST_MAX_WORKERS=2`，`npm test --` 传入 5 个相关文件，改动前 49 项通过，改动后 50 项通过。`npm run test:fast` 通过 10 个文件、64 项用例。`npm run verify:types` 通过，以上命令退出码均为 0。
- 在原工程设置 `VITEST_MAX_WORKERS=2`，完整 `npm run verify` 退出 0。1,115 个文件全部通过，8,092 项通过、3 项跳过，另有 24 项压力测试通过。75 项一致性检查和 16 个变异测试通过。语句、分支、函数、行覆盖率分别为 99.38%、98.02%、99.01%、99.62%。与第十七批相比，覆盖到的语句和行各少 1 个，分支少 2 个，函数数量不变。

## 2026-12-28 第十七批结构优化

以已推送到 `origin/develop` 的第十六批 `1e88a547` 为基线，本批处理 CR-3 [核心循环测试](../tests/coverage/wave7/autonomy/coreLoop.coverage.test.ts)。取消修复 `3f3da612` 与其余测试改造分开提交。

### 第十七批改动与复核

- [工具执行护栏](../src/kernel/core/loop/toolExecutionGuard.ts)在调用工具前检查取消，但工具也可能在启动时同步触发取消。原来的私有等待逻辑会立即返回取消，漏掉已启动任务随后抛出的错误。现在复用 `StepCancellation.wait` 接收迟到的结果，并在工具报错时复查会话信号。看门狗仍先报告超时，再取消本次调用。
- 从 `execute` 观察有无会话信号时的结果、启动和等待期间的取消原因、非瞬态失败的原始错误及调用次数。检查工具实际收到的信号在结束后没有残留监听器。[取消边界测试](../tests/unit/cancellationBoundaries.test.ts)还覆盖工具收到取消就立即报错的情况。
- 审批测试原先只断言事件数量不小于零。现在通过 `AuditRecorder.records()` 核对未登记、已登记、清除后的请求摘要。快照测试使用有效的校准单元，填满 256 项后重复访问首项，再加入新项，验证最早一项被淘汰、第二项仍在、首项再次写入时标识不变。
- 沿用[语法树统计口径](#测试分层与双重类型断言)，本文件的双重类型断言从 5 处降至 0，全仓测试从 961 处降至 956 处。内联对象从 119 处降至 118 处，具名类型从 738 处降至 734 处，转换后紧接属性访问的仍有 71 处。下一步复核[本地检索测试](../tests/coverage/wave7/autonomy/nativeSearch.coverage.test.ts)中直接调用 `Bm25Index` 私有方法删除词项的用例。

### 第十七批验证

- 原工程使用 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.1.2、Vitest 5.1.2。修复前新增启动时取消用例，该文件 10 个用例的断言全部通过，但 Vitest 报 1 个未处理的 `ECONNRESET`，命令退出 1。初次复用等待逻辑后，工具同步拒绝的反例收到工具错误，未保留 `parent`，命令退出 1。
- 修复后设置 `VITEST_MAX_WORKERS=2`，`npm test --` 传入 11 个相关文件，82 项通过。`npm run test:fast` 通过 10 个文件、64 项用例。`npm run verify:types` 通过，以上命令退出码均为 0。
- 在原工程设置 `VITEST_MAX_WORKERS=2`，对两部分改动一起运行完整 `npm run verify`，整链退出 0。1,115 个文件全部通过，8,091 项通过、3 项跳过，另有 24 项压力测试通过。75 项一致性检查和 16 个变异测试通过。语句、分支、函数、行覆盖率分别为 99.38%、98.02%、99.01%、99.62%。分支和行覆盖率较第十六批各下降 0.01 个百分点，未调整门槛或豁免。

## 2026-12-28 第十六批结构优化

本批从已推送的第十五批 `b2f88c7a` 开始，复核 CR-3 的[核心执行测试](../tests/coverage/wave7/autonomy/core.coverage.test.ts)。测试通过实际请求和会话记录暴露了两个续写问题。续写修复 `52c0eefe` 和其余测试改造分开提交。

### 第十六批改动与复核

- 三次响应依次返回“上”“中”“下”时，第三次请求原本带了“上”和“上中”。多段推理使用 `thinking.text` 时，最后一段会覆盖此前的内容。[续写处理](../src/kernel/core/modelContinuation.ts)现在只把最新片段追加到请求，最终汇总正文、未签名的推理和用量。新推理带签名时单独保留该段，合并后的内容不复用原签名。测试还覆盖旧字段、空片段和半截工具调用。
- 通过 `StepRunner.run` 执行两个工具调用，再向事件日志追加重复、无关和非法结果。检查本步结果按调用编号去重，非法成功标记和非文本输出按失败和空串处理。流式测试核对重置、正文和工具参数更新的顺序与会话编号。
- 通过 `TurnRunner.run` 对照空记录和正常回合，检查记忆提取的触发条件。提取器显式声明临时目录中的写入目标，经过现有写入检查。检查点测试在存储端口核对会话锁与实际读写，覆盖恢复、应用和未提供锁的存储后端。
- 沿用[语法树统计口径](#测试分层与双重类型断言)，该文件的双重类型断言从 12 处降至 0。全仓测试从 973 处降至 961 处，内联对象从 123 处降至 119 处，具名类型从 745 处降至 738 处。转换后紧接属性访问的有 71 处。下一步检查[核心循环测试](../tests/coverage/wave7/autonomy/coreLoop.coverage.test.ts)中取消、提前完成和失败时的公开行为。

### 第十六批验证

- 原工程使用 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.1.2、Vitest 5.1.2。原文件 12 项测试通过，在修复前运行新增的续写场景，3 项失败，退出 1。首次修复触发类规模检查，拆出续写逻辑后 `npm run god:check` 退出 0，未调整门槛。
- 修复及测试改造后，`npm test --` 传入 6 个相关文件，68 项通过。`npm run test:fast` 通过 10 个文件、64 项用例，`npm run verify:types` 通过。以上命令退出码均为 0。
- 在原工程对两部分改动一起运行 `npm run verify`，设置 `VITEST_MAX_WORKERS=2`。一次运行在覆盖率阶段中断，重新从头执行后整链退出 0。1,115 个文件全部通过，8,088 项通过、3 项跳过，另有 24 项压力测试通过。75 项一致性检查和 16 个变异测试通过。语句、分支、函数、行覆盖率分别为 99.38%、98.03%、99.01%、99.63%。

## 2026-12-28 第十五批结构优化

以已推送到 `origin/develop` 的第十四批 `b30dc364` 为基线，本批处理 CR-3 [第七批列出的两组测试](#第七批改动与复核)。仅修改测试和文档。验证环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.1.2、Vitest 5.1.2。

### 第十五批改动与复核

- [文件工具](../tests/coverage/wave7/autonomy/fsTools.coverage.test.ts)从工具入口检查并发写入、权限拒绝、补丁匹配和回滚。原批量锁测试在第一把锁就失败，无法证明会释放已获取的锁。现在先占用第二把锁，确认批量操作已取得第一把锁并进入等待，再取消并重新取得第一把锁。
- 通过协调器提供的租约模拟备份失败和租约丢失，检查磁盘原文、失败目标和下次调用时的日志恢复。解析器返回空目标、跨进程锁创建失败仍使用单次公开方法替身，测试结束恢复。
- [自主任务](../tests/coverage/wave7/autonomy/autonomy.coverage.test.ts)从模型实际收到的请求检查工具证据和递归工具过滤。通过 `run` 和 `resume` 检查取消、绑定目录回滚、终态回放和重复记账。续跑在预读与加锁之间更换规格，确认锁内校验拒绝执行并释放锁。抢锁时分别更换持有者的进程号、主机名和时间，核对新锁内容未被删除。
- 沿用[语法树统计口径](#测试分层与双重类型断言)，两份测试的双重类型断言分别从 10 处和 13 处降至 0。全仓测试从 996 处降至 973 处，内联对象从 139 处降至 123 处，具名类型从 752 处降至 745 处。转换后紧接属性访问的有 72 处。下一批重点检查 [StepRunner 的结果收集和内容合并](../tests/coverage/wave7/autonomy/core.coverage.test.ts)，区分直接调用私有方法和刻意构造的非法事件。

### 第十五批验证

- 原工程 `npm test --` 传入上述两个文件，改动前 35 项通过，改动后 38 项通过。`npm run test:fast` 通过 10 个文件、64 项用例。`npm run verify:types` 通过，以上命令退出码均为 0。
- 完整 `npm run verify` 在原工程设置 `VITEST_MAX_WORKERS=2`，退出 0。1,115 个文件全部通过，8,085 项通过、3 项跳过，另有 24 项压力测试通过。75 项一致性检查和 16 个变异测试通过。语句、分支、函数、行覆盖率分别为 99.38%、98.03%、99.01%、99.63%。与第十四批相比，覆盖到的语句和行各少 3 个，分支少 1 个，函数数目相同。未修改覆盖率门槛或豁免。

## 2026-12-28 第十四批结构优化

以已推送到 `origin/develop` 的第十三批 `0d9c98c6` 为基线，本批完成 CR-2 最后 4 项。验证环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.1.2、Vitest 5.1.2。

### 第十四批改动与复核

- [模型路由切片](../src/kernel/config/slices/modelRoutingSlice.ts)接管推理档位、模型路由和路由价格。文件分组及环境键不变，宿主价目表仍只走 SDK。单独的路由结构检查保留原有错误路径，完整文件和启动快照还要求有效策略与非空候选。非法路由在初始化回执前失败。
- 路由条目仍可使用每千 token 的旧价格，沿用 RouterEntryPricing 的换算。检查拒绝混用单位、溢出、负数及无效缓存读写价格。[预算测试](../tests/unit/config/modelRoutingSlice.test.ts)核对同一条路由中显式价格优先和旧单位换算。
- [遥测端口](../src/kernel/config/runtimeTelemetryGuard.ts)按宿主注入的服务归入 A 类，保留实例身份。启动时先检查三个方法或路径选项，再按原有次序创建文件遥测。宿主显式关闭仍优先于配置端口。[宿主测试](../tests/contract/embedOneCall.test.ts)检查两个实例互不覆盖。
- [原清单](CONFIG_OWNERSHIP.md#sdk-可调字段的复核范围)完成 65/65 项。64 项可调值均有切片，另 1 项为端口。生成表从 79 行增至 82 行，消费检查从 84 个不同字段名增至 87 个。

### 第十四批验证

- 原工程改动前 `npm test --` 传入 22 个相关文件，308 项通过，退出 0。先加回归用例后运行 2 个文件，5 项通过、4 项失败，退出 1。原快照未登记和校验这组模型配置，SDK 也能接收不完整的遥测端口。
- 首次 `npm run verify` 有 8,081 项通过、3 项跳过，函数覆盖率 98.99% 未达 99%，退出 1。定位到新增的私有构造器没有运行路径。遥测改用无状态校验器实例，路由的结构与完整规则分别注入校验器。新增同一份路由草稿经两个入口检查的回归用例，覆盖率门槛和豁免未调整。
- 调整后 `npm test --` 传入 26 个文件，327 项通过。`npm run verify:types`、`npm run arch:update`、`npm run arch:check`、`npm run boundary:check` 均退出 0。
- 第二次整链在 CPU 满载期间有 5 个文件出现超时或子进程失败，中止该轮，退出 -1。原环境单独运行 `npm test --` 传入这 5 个文件，53 项通过，退出 0。
- 在原工程仅为本次运行设置 `VITEST_MAX_WORKERS=2`，完整 `npm run verify` 退出 0。1,115 个测试文件全部通过，8,082 项通过、3 项跳过，另有 24 项压力测试通过。语句、分支、函数、行覆盖率分别为 99.39%、98.03%、99.01%、99.63%。75 项一致性检查和 16 个变异测试通过，公开面仍为 13 个入口、594 个符号、2,450 个声明。

## 2026-12-28 第十三批结构优化

以已推送到 `origin/develop` 的第十二批 `3012e009` 为基线，本批处理 CR-2 的 4 个工具设置。验证环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.1.2、Vitest 5.1.2。

### 第十三批改动与复核

- [工具设置](../src/kernel/config/slices/toolSettingsSlice.ts)接管延迟工具、读缓存、决策和媒体配置。延迟工具清单只允许宿主传入。文件白名单由其余三个配置段派生，受限工作区保留读缓存设置并过滤决策与媒体配置。
- 缓存上限须为正安全整数。决策配置允许单层只覆盖部分字段，最终声明必须指定模式，非关闭模式仍由工具装配器核对执行端口。媒体配置拒绝类型错误、非法枚举、空路径和非有限数，保留[原有解析规则](../src/kernel/config/mediaConfigResolver.ts)及上限、下限与环境优先级。最后一个使用旧字段规则表的读缓存迁移后，移除旧表及其两份内部类型。
- [SDK 可调字段](CONFIG_OWNERSHIP.md#sdk-可调字段的复核范围)由 57/65 项迁至 61/65 项。生成表由 75 行增至 79 行。消费检查按不同字段名计由 81 个增至 84 个，`media` 与限额切片中的同名段只计一次。剩余模型 3 项、观测 1 项。

### 第十三批验证

- 改动前在原工程执行 `npm test --`，传入 21 个相关文件，264 项通过，退出 0。[新增回归测试](../tests/unit/config/toolSettingsSlice.test.ts)在旧代码上 2 项通过、2 项失败，退出 1。直接生成快照时未拒绝非法延迟工具清单，也未记录这组配置。
- 迁移后 `npm test --` 传入 22 个文件，270 项通过。`npm run verify:types`、`npm run arch:update`、`npm run docs:config`、`npm run docs:modules`、`npm run config:consumer:check` 和 `npm run api:check` 均退出 0。覆盖率索引只同步 2 个已有构造器的行号，豁免仍为 316 条。
- 增加单层覆盖决策跟踪开关的合并断言后，`npm test -- tests/unit/config/toolSettingsSlice.test.ts tests/unit/decisionEngineInjection.test.ts` 通过 8 项，退出 0。原工程 `npm run verify` 整链退出码 0，75 项一致性检查与 16 个真实变异均通过。13 个公开入口、594 个符号和 2450 条声明与原快照一致。运行时环、含类型文件环、跨层违规和核心对具体实现的直接依赖均为 0。
- 1114 个测试文件全部通过，8076 项通过，3 项按原有条件跳过。9 个文件的 24 项压力测试全部通过，200 步用例耗时 5440 毫秒。语句覆盖率 99.39%、分支 98.04%、行 99.64%、函数 99.00%（9013/9104）。未改动依赖、锁文件、公开接口基准和检查阈值。

## 2026-12-28 第十二批结构优化

以已推送到 `origin/develop` 的第十一批 `82c7d928` 为基线，本批处理 CR-2 的 3 个扩展配置段。验证环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。

### 第十二批改动与复核

- [扩展配置切片](../src/kernel/config/slices/extensionSettingsSlice.ts)接管插件、演化奖励和能力策略。SDK、直接构建与文件入口使用同一套字段约束，文件白名单取自切片。缺省不补写，关闭功能仍检查显式参数。受限工作区会过滤这三个配置段。
- 插件权限沿用已登记的权限列表，权限缺省仍拒绝。能力配置复用现有的信任与隔离档位，装配时仍只能收紧默认档。[来源路径](../src/contracts/ports/config/capabilityConfig.ts)沿用只校验和透传的约定。演化候选数、采样数和每桶归档上限要求正安全整数，奖励和增益阈值允许 0。启用和自动执行保持独立。
- [SDK 可调字段](CONFIG_OWNERSHIP.md#sdk-可调字段的复核范围)由 54/65 项迁至 57/65 项。生成表由 72 行增至 75 行，消费检查由 78 个不同字段名增至 81 个。剩余 8 项为工具 4 项、模型 3 项和观测 1 项。

### 第十二批验证

- 原工程 `npm test --` 传入 17 个相关文件，改动前 202 项通过，退出 0。新增的[回归用例](../tests/unit/config/extensionSettingsSlice.test.ts)在旧实现上 3 项失败，退出 1。直接生成快照时未拒绝未知插件权限，也未记录这组配置。
- 首次 `npm run arch:update` 退出 1，发现两处跨模块内部引用。将演化字段规则移到[启动配置层](../src/kernel/config/evolutionRlvrSchema.ts)后重新运行退出 0。运行时环、含类型文件环、跨层违规和核心对具体实现的直接依赖均为 0。
- 增加分组写入与读取、受限工作区过滤检查后，`npm test --` 传入 19 个相关文件，223 项通过，退出 0。`npm run verify:types`、`npm run docs:config`、`npm run docs:modules` 和 `npm run config:consumer:check` 均退出 0。覆盖率索引只同步 1 个原有构造器的行号，豁免仍为 316 条。
- 原工程 `npm run verify` 整链退出码 0。75 项一致性检查和 16 个真实变异均通过。13 个公开入口、594 个符号和 2450 条声明与原快照一致。未改动依赖、锁文件、公开接口基准和检查阈值。
- 1113 个测试文件全部通过，8070 项通过，3 项按原有条件跳过。9 个文件的 24 项压力测试全部通过，200 步用例耗时 4676 毫秒。语句覆盖率 99.39%、行 99.63%、函数 99.00%（9019/9110）。分支覆盖率 98.02%，较上一批下降 0.01 个百分点，仍通过原门槛。

## 2026-12-26 第十一批结构优化

第十批安全配置迁移 `f503cc93` 已推送到 `origin/develop`，远端回读与本地一致。本批在该提交上继续 CR-2。验证环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。

### 第十一批改动与复核

- [上下文配置切片](../src/kernel/config/slices/contextSettingsSlice.ts)接管 4 个字段。记忆作用域仅允许 SDK 提供，去除首尾空白后必须非空。其余 3 段保留文件入口，与 SDK 使用同一套校验规则。检索条数和令牌上限必须为正安全整数，缓存命中率阈值严格介于 0 和 1 之间。拒绝未知的嵌套键和非法档位，保留出厂默认值。
- [运行时装配器](../src/kernel/config/runtimeConfigInstaller.ts)显式传递启动环境快照。[嵌入端口装配](../src/kernel/config/embeddingStackAssembly.ts)使用同一份环境确定召回开关、缓存目录、离线和预热设置。显式关闭优先于环境值。诊断读取已解析的档位，保留请求开启但端口不可用时的降级提示。
- [SDK 可调字段](CONFIG_OWNERSHIP.md#sdk-可调字段的复核范围)由 50/65 项迁至 54/65 项，生成表由 68 行增至 72 行，消费检查按不同字段名计由 74 个增至 78 个。剩余 11 项按扩展 3 项、工具 4 项、模型 3 项和观测 1 项的顺序复核。

### 第十一批验证

- 改动前在原工程运行 `npm test --`，传入 16 个相关文件，172 项通过，退出 0。新增的[快照](../tests/unit/config/configSnapshotComposer.test.ts)和[单独装配](../tests/coverage/wave4/media-context/embeddingStackAssembly.coverage.test.ts)用例在旧实现上共 3 项失败，退出 1。原切片未记录这 4 项、空作用域错误缺少完整字段路径，单独装配未使用传入环境。
- 初次复测有 1 项仍依赖隐式环境。改为显式传入捕获的环境并保留开关断言，补测文件校验对每段只读一次。原工程 `npm test --` 传入 17 个相关文件，180 项通过，退出 0。`npm run verify:types`、`npm run arch:update`、`npm run docs:config`、`npm run docs:modules` 和 `npm run config:consumer:check` 均退出 0。覆盖率索引仅同步 3 个原有构造器的行号，豁免仍为 316 条。
- 首次 `npm run verify` 在公开接口检查退出 1。启动层不再调用 `MemoryGovernance.scope` 后，曾误删该公开方法的可选来源参数。现保留[原接口](../src/governance.ts)和配置错误、调用参数错误两种错误码，新增[兼容性测试](../tests/unit/memoryGovernance.test.ts)。修复后 `npm test --` 传入记忆治理、作用域、启动快照和 SDK 配置的 4 个文件，34 项通过。`npm run api:check` 与原快照一致，两条命令均退出 0。
- 同一环境重新运行原工程 `npm run verify`，整链退出码 0。75 项一致性检查和 16 个真实变异均通过。13 个公开入口、594 个符号和 2450 条声明与原快照一致。运行时环、含类型文件环、跨层违规和核心对具体实现的直接依赖均为 0。
- 1112 个测试文件全部通过，8065 项通过，3 项按原有条件跳过。9 个文件的 24 项压力测试全部通过，200 步用例耗时 6817 毫秒。语句覆盖率 99.39%、分支 98.03%、行 99.63%、函数 99.00%（9023/9114）。未改动依赖、锁文件、公开接口基准和检查阈值。

## 2026-12-26 第十批结构优化

第九批公共工具层迁移 `b5be7476` 已推送到 `origin/develop`，回读的远端提交与本地一致。本批以该提交为基线，处理 CR-2 的 10 个安全项。环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。未改动依赖、锁文件和检查阈值。

### 第十批改动与复核

- [访问策略](../src/kernel/config/slices/accessPolicySlice.ts)统一权限、角色、校准自主性、信息流和网络策略的段规则。文件校验器复用这些规则，保留段名、规则下标与首错提示。权限裁决原先先转字符串再校验，数组 `["allow"]` 也能通过，现只接受规则枚举中的字符串。单条规则仍需至少一个匹配条件。
- [工具防护](../src/kernel/config/slices/toolSafetySlice.ts)统一 SDK 和直接构建入口的 CTA 模式、三种提示注入防护设置和自验证配置。缺省时不补写，关闭策略仍检查显式参数。未知的自验证选项会在启动时被拒绝。保留宿主默认 shadow、直接装配缺省和显式 off 的区别。
- [出站策略](../src/kernel/config/ssrfPolicyValidator.ts)保留 SDK 回调身份，文件拒绝注入回调和已解析策略。端口范围和空闲超时上限由[公共结构定义](../src/kernel/config/schema/networkEgressShape.ts)提供，超时越界在启动时即拒绝。运行期网络守卫继续检查代理令牌。[测试](../tests/unit/config/securityPolicySlices.test.ts)检查关闭、未知键、嵌套快照隔离、每段读取一次、超时边界和出错时不泄漏凭据。
- [可调字段](CONFIG_OWNERSHIP.md#sdk-可调字段的复核范围)从 40/65 项迁至 50/65 项。生成表从 58 行增至 68 行，消费检查按不同字段名计从 64 个增至 74 个。剩余 15 项涉及上下文 4 项、扩展 3 项、工具 4 项、模型 3 项和观测 1 项。

### 第十批验证

- 原工程 `npm test --` 传入 19 个相关文件，改动前 226 项通过，退出 0。新增[回归测试](../tests/unit/config/securityPolicySlices.test.ts)后单跑退出 1，直接装配未拒绝非法 CTA 模式，文件未拒绝数组形式的权限裁决。
- 迁移初次复测暴露出文件枚举入口漏检代理端口、角色列表报错路径改变以及可选属性类型不匹配。修复后 `npm test --` 传入 20 个相关文件，233 项通过，退出 0。`npm run verify:types`、`npm run arch:update`、`npm run docs:config`、`npm run docs:modules` 和 `npm run config:consumer:check` 均退出 0。覆盖率索引只同步了 4 个原有构造器的行号，豁免仍为 316 条。
- 首次原工程 `npm run verify` 退出 1。唯一失败的[代理端口契约](../tests/contract/egressProxy.test.ts)表明，直接构造代理时，含越界整数的列表仍须按其中的合法端口过滤。现由[代理](../src/kernel/adapters/sandbox/egressProxy.ts)检查监听端口和目标端口列表的整数类型，按原非空列表执行匹配，避免全部越界时放行。文件和 SDK 在启动时继续拒绝任何越界端口。修复后 `npm test --` 传入代理、出站守卫、配置切片和 SDK 的 6 个测试文件，50 项通过，退出 0。
- 修复后在相同环境重新执行原工程 `npm run verify`，八个阶段整链退出码 0。75 项一致性检查和 16 个真实变异均通过。13 个公开入口、594 个符号、2450 条声明与快照一致。架构检查的运行时环、含类型的文件环、跨层违规和核心对具体实现的直接依赖均为 0。
- 1112 个测试文件全部通过，8061 项通过，3 项按原有平台和原生模块条件跳过。9 个文件的 24 项压力测试全部通过，200 步用例耗时 4853 毫秒。语句覆盖率 99.39%、分支 98.03%，较第九批分别下降 0.01 和 0.02 个百分点。行覆盖率 99.63%、函数 99.00%（9024/9115），均通过原门槛。

## 2026-12-26 第九批结构优化

第八批契约调整 `cb228f08` 已推送到 `origin/develop`，回读的远端提交与本地一致。本批按[待办顺序](OPTIMIZATION_BACKLOG.md#结构优化后续cr-2026-12-25)处理 CR-1。环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。未修改依赖、锁文件或检查阈值。

### 第九批改动与复核

对 `src/kernel/util` 的 164 个 TS 文件，沿用[源码依赖扫描](../scripts/lib/sourceDependencies.ts)与[模块归属](../scripts/lib/moduleDependencyMatrix.ts)，从实现反向追踪到工具层以外的源码，计入类型引用、内部调用和转导出。按文件找到 32 个仅供一个模块使用的文件。再按每个入口实际导入的符号拆开核对，另找到 7 个。例如上下文和文件工具都用目录遍历，但只有文件工具使用 GlobMatcher。

| 归属 | 迁回文件数 | 调用方与职责 |
| --- | ---: | --- |
| 工具 | 10 | [文件工具](../src/kernel/adapters/tool/fs/globTool.ts)的匹配和读取限制、工具工作区、图片探测、网页和 PDF 提取、命令解释、输出解码、结果文案 |
| 策略与安全 | 6 | [审批](../src/kernel/adapters/approval/commandCanonicalizer.ts)的命令规范化、沙箱路径和 POSIX 命令处理 |
| 上下文与记忆 | 6 | [工具暴露词表](../src/kernel/context/toolExposureLexicon/toolExposureLexicon.ts)、遍历时让出事件循环、记忆存储的有界日志 |
| 审计与回执 | 5 | 审计、遥测和提升记录共用[摘要链](../src/kernel/receipts/hashChain.ts)与序列校验，提升记录的互斥锁归治理模块 |
| 持久化 | 3 | [会话归档](../src/kernel/adapters/storage/sessionArchiveLayout.ts)的文件编解码、事件校验和存储操作队列 |
| 启动与装配 | 3 | [配置凭据转换](../src/kernel/config/dpapi.ts)、工作区标识和工具调度器池 |
| 宿主协议 | 2 | [工作台宿主](../src/kernel/composition/workbenchHostFactory.ts)的端口选择与探测 |
| 扩展与自主任务 | 2 | 工作流、子任务、调度器和工作进程使用的[并发限制](../src/kernel/autonomy/concurrencyLimiter.ts)与并行映射 |
| 模型访问 | 2 | [模型路由](../src/kernel/adapters/model/modelRouter.ts)的 UCB1 选择器及统计类型 |

- 移出 39 个文件，撤销 16 个转发入口。工具与上下文通过[文案入口](../src/kernel/util/api/catalog.ts)共用加载和校验。评测与自主任务使用同一个[验证命令入口](../src/kernel/util/api/verifyCommand.ts)。[入口清单](../scripts/lib/moduleInterfaces.ts)同步移除旧工具层对核心策略、投影和消息入口的访问权限。
- 剩余 110 个文件中，69 个实现或配套类型由两个及以上模块使用，27 个是具名入口。另有 14 个文件属于 7 组仅发现测试引用的实现及类型，分别为工作区安全读取、重试、JSON 对象文件、本地日期、媒体类型、可移植路径和分位数估计。按[接线记录](WIRING.md#2-零入边处置)保留。未核实仓外直接导入内部路径的情形。
- [依赖矩阵](ARCHITECTURE.md)中，公共工具层与核心双向运行时及类型引用均为 0。工具、策略与安全、审计与回执对公共工具层的运行时引用分别从 139、36、33 降至 112、25、23。调度器池迁回组合根后，组合根多了一条对共享调度器选项的类型引用。
- **后续顺序**为 CR-2 的[25 个可调字段](CONFIG_OWNERSHIP.md#sdk-可调字段的复核范围)，先复核其中 10 个安全项。之后处理 CR-3 的[文件工具和自主任务测试](#第七批改动与复核)，再复核 CR-8 的[4 个平台适配器](STATIC_REVIEW.md#保留的-4-个平台适配器)和[316 条覆盖率豁免](adr/ADR-008-coverage-evidence.md#豁免与后续调整)。阶段 6.3 仍需[连续 2 至 3 个真实功能或扩展 PR](#真实功能-pr-复核)，不把本轮结构调整计作样本。

### 第九批验证

- 原工程两组 `npm test --` 在各自迁移前后均退出 0。首组 46 个文件的 369 项全部通过。第二组 20 个文件中 245 项通过，1 项仅 Linux 运行。两组有重叠，未合计用例数。
- 首次 `node scripts/v8IgnoreIndex.ts` 退出 1。拆分网页提取导入后原有分支从第 184 行移至第 185 行。复核后用 `node scripts/v8IgnoreIndex.ts --update` 同步位置，复查退出 0。后续匹配器导入拆分使 grep 的 4 条记录各后移一行。沙箱路径校验的原有记录与 Windows 凭据子进程的许可路径随文件迁移，豁免总量仍为 316 条。`npm run arch:update` 和 `npm run docs:modules` 均退出 0。
- 原工程 `npm run verify` 八个阶段整链退出码 0。75 项一致性检查和 16 个真实变异均通过。运行时环、含类型的文件环、跨层违规和核心对具体实现的直接依赖均为 0。13 个公开入口、594 个符号、2450 条声明与快照一致。
- 1111 个测试文件全部通过，8053 项通过，3 项按原有平台和原生模块条件跳过。9 个文件的 24 项压力测试全部通过，200 步用例耗时 9662 毫秒。语句覆盖率 99.40%、分支 98.05%、行 99.63%、函数 99.00%（9034/9125），与第八批一致。

## 2026-12-26 第八批结构优化

第七批调度修复 `f4912fa6` 和测试改动 `92965ebc` 已推送到 `origin/develop`，回读的远端提交与本地一致。本批以 `92965ebc` 为基线，完成 CR-4 剩余的契约复核。环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。未改动依赖、锁文件、覆盖率阈值或豁免。

### 第八批改动与复核

沿用[首批分类口径](#契约微文件的复核范围)，逐项复核小于 500 字节且只有一个外部源码文件引用的 12 个候选，以及没有外部源码引用的 2 个候选。先检查端口、转导出和调用点，再决定归属。

| 候选 | 处理依据 |
|---|---|
| ProviderPreset | 仅为别名，[预设表](../src/kernel/config/providerPresets.ts)和配置构建器直接使用现有的 ProviderPresetConfig |
| McpStdioServerOptions | 仅供 MCP 连接器和传输层使用。[启动选项](../src/protocols/mcp/mcpStdioTransport/mcpStdioServerOptions.ts)从 McpServerConfig 选取字段，仍要求提供 command |
| EffectEntry、EffectIntent、EffectResult、EffectReconciliation | 与 EffectClass 一并迁至[效果日志](../src/kernel/adapters/storage/effectJournal.ts)所在的存储模块。保留跨模块的 EffectJournalPort 和 EffectState，旧记录格式与重放逻辑未改 |
| ToolResourceDomainBinding | 与[默认绑定表](../src/kernel/core/toolResourceDomainBinding.ts)合并，归唯一使用方 ToolResourceGate 所在的内核。浏览器操作和截图仍跨会话互斥 |
| TraceReadRequest | 请求和配套的 TraceReadResult 在仓内均无调用方，删除声明及对应的接线登记。实际查询走 [TraceIntrospectionPort](../src/contracts/ports/telemetry/traceIntrospection/traceIntrospectionPort.ts) |
| CronSchedulePort、CronNextRun、CronValidation、RoutineRetryOptions | 保留[调度器](../src/contracts/ports/schedule/routineSchedulerOptions.ts)可注入的调度端口、校验结果、下次执行时间和重试选项 |
| TraceEntry、VectorSearchHit | 保留追踪查询和[向量检索](../src/contracts/ports/context/vectorStorePort.ts)的返回元素。后者虽无外部生产源码引用，仍有[端口测试](../tests/unit/vectorStorePort.test.ts) |

14 个候选中移出或删除 8 个，保留 6 个。另有 3 个较大的关联文件随之迁移、合并或删除。契约文件从 830 个降至 819 个。小于 500 字节的文件从 321 个降至 313 个，其中同名公开声明 247 个、多个外部源码文件引用 60 个、仅一个 5 个、无引用 1 个。同名仅用于筛选，仓外对内部路径的引用未验证。效果日志测试直接从方法参数推导类型，测试中 `as unknown as` 从 997 处降至 996 处。

### 第八批验证

- 原工程 `npm test --` 传入 23 个相关测试文件，迁移前后均为 360 项通过，退出码均为 0。`npm run verify:types`、`npm run arch:update`、`npm run docs:modules`、`npm run offpath:check` 均退出 0。从主入口不可达的源码行数从 31964 降至 31938，对应上限由 31969 收紧到 31938。
- 原工程 `npm run verify` 八个阶段整链退出码 0。75 项一致性检查、16 个真实变异均通过。13 个公开入口、594 个符号、2450 条声明与快照一致。运行时环、含类型的文件环和内核对具体实现的直接依赖均为 0。
- 1111 个测试文件全部通过，8053 项通过。3 项按原条件跳过，分别涉及 Windows 文件权限、仅 Linux 的只读目录场景和原生模块不可用时的降级。9 个文件的 24 项压力测试全部通过，200 步用例耗时 7355 毫秒。
- 语句覆盖率 99.40%、分支 98.05%、行 99.63%。函数覆盖仍为 9034/9125，报告显示 99.00%，达到原门槛。

## 2026-12-26 第七批结构优化

第六批配置校验修复 `a8b9da44` 已推送到 `origin/develop`，回读的远端提交与本地一致。本批以该提交为基线，处理 CR-3 的租约、隔离失败和构造器测试。环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。未改动依赖、锁文件、覆盖率阈值或豁免。

### 第七批改动与复核

- [调度器](../src/kernel/automation/routineScheduler.ts)续租时，未认领的任务没有租约编号，在本次认领表里也查不到编号。旧逻辑把两个缺失值判为匹配，改写了其他作用域及已停用任务的到期时间，还会把它们计入续租数量。现在必须持有租约，且作用域、任务名和租约编号都与本次认领一致才续期。
- [调度测试](../tests/unit/routineScheduler.test.ts)通过 `tick`、`list`、`reconcile` 和持久化文件观察旧租约恢复、续期、写盘失败和执行中止。另一调度器已提交结果时，迟到的执行不能覆盖该记录。损坏文件测试核对实际隔离路径和原始内容。校验期间文件已被移走时，同步与异步入口都报告隔离失败。
- 自验证策略改用 [SelfVerifyPolicy.from](../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts)。其余六个类在类型检查时验证不能直接构造，运行时分别检查资产包往返、内存声明、检索审计、插件扫描、序列校验和数组守卫。[检索审计测试](../tests/coverage/wave7/autonomy/agentStepAssembler.coverage.test.ts)使用独立的会话记录器，第二次装配后再调用第一份审计回调，检查事件和授权没有串到另一个会话。
- 沿用[语法树统计口径](#测试分层与双重类型断言)，测试中 `as unknown as` 从 1011 处降到 997 处。其中构造器从 7 降到 0，内联对象从 144 降到 139，具名类型从 755 降到 753。仍有 73 处转换后紧接成员访问。下一步优先检查[文件工具](../tests/coverage/wave7/autonomy/fsTools.coverage.test.ts)和[自主任务](../tests/coverage/wave7/autonomy/autonomy.coverage.test.ts)的私有方法调用。故意向调度器传入 `null` 的非法输入用例保留。

### 第七批验证

- 原工程 `npm test --` 传入调度器和 7 个构造器相关测试文件，改动前 93 项通过。新增用例后，`npm test -- tests/unit/routineScheduler.test.ts -t "续租只更新"` 退出 1，两个未认领任务都被写入了到期时间。修复后单跑调度器 30 项通过，退出 0。
- 改写隔离测试时，首次把已有锁文件也计入新增文件，单跑退出 1。改为比对读前和读后的文件集合，再核对隔离件内容。最终 8 个文件的 96 项测试和 `npm run verify:types` 均退出 0。
- 原工程 `npm run verify` 八个阶段整链退出码 0。75 项一致性检查和 16 个真实变异均通过。13 个公开入口、594 个符号、2450 条声明与快照一致。1111 个测试文件全部通过，8053 项通过，3 项因 Windows 文件权限、仅 Linux 的只读目录场景和本机原生模块已就绪而跳过。9 个文件的 24 项压力测试全部通过，200 步用例耗时 6165 毫秒。
- 语句覆盖率 99.40%、分支 98.05%、行 99.63%。移除对六个空私有构造器的直接调用后，函数覆盖从 9040/9125 降到 9034/9125。报告显示 99.00%，达到原门槛。按当前分母再少覆盖一个函数即低于 99%。

## 2026-12-26 第六批结构优化

第五批的压缩缓存隔离修复 `19e5fa6a` 和上下文迁移 `90a77a6e` 已推送到 `origin/develop`。远端回读与本地提交一致。本批以 `90a77a6e` 为基线，继续处理 CR-2。环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。未修改依赖、锁文件或校验阈值。

### 第六批改动与复核

- [主任务限额](../src/kernel/config/slices/turnLimitsSlice.ts)统一校验主任务步数和 SDK 回合预算。宿主步数优先于配置，配置优先于环境。宿主覆盖时仍拒绝非法的配置步数。未采用的环境值不参与步数解析。环境覆盖值继续按十进制解析，空白按未设置处理。旧数字表和专用规则已移除。
- 步数 0 表示不限步数。SDK 回合预算 0 表示继续采用环境硬预算。环境预算仍由 [runtimePolicy](../src/kernel/config/slices/runtimePolicySlice.ts) 解析。[回合限额测试](../tests/unit/config/configSnapshotComposer.test.ts)覆盖硬预算、软预算和两种零值行为。直接构建运行时使用已解析的默认值，旧字段投影不补写调用方未传的步数。
- [原生工具](../src/kernel/config/slices/toolExecutionSlice.ts)和[工作区技能](../src/kernel/config/slices/workspaceSkillsSlice.ts)只接受显式布尔开关。原型上继承的开关不会开启功能。新增的四个 SDK 映射中仅 `maxSteps` 也是配置文件键。[文件层测试](../tests/unit/config/configSliceFieldGuard.test.ts)核对键归属、读取次数及非法上限。
- [SDK 可调字段](CONFIG_OWNERSHIP.md#sdk-可调字段的复核范围)从 36/65 项迁至 40/65 项。剩余 25 项包括 15 个配置段、9 个字符串、枚举、映射或其他复合输入及一个遥测端口。自动生成的配置表有 58 行切片字段。消费检查按字段名合并同名项并计入文件键，从 61 项增至 64 项，环境预算与 SDK 预算共用同一个字段名。

### 第六批验证

- 原工程 `npm test --` 传入 19 个配置、宿主和预算测试文件。改动前 220 项通过。补充反例后单跑 `npm test -- tests/unit/config/configSnapshotComposer.test.ts tests/contract/sdkConfigValidation.test.ts` 退出 1，直接构建未拒绝负步数。首次迁移后复测发现默认步数被写回旧字段投影，退出 1。改由运行时装配器使用已解析的主任务限额，保留原缺省断言，最终 224 项通过，退出 0。
- 原工程 `npm run verify` 八个阶段整链退出码 0。3273 个源码文件无运行时环、含类型文件环、跨层违规或核心具体依赖。75 项一致性检查、16 个真实变异及删除守卫测试的反例通过。13 个公开入口、594 个符号、2450 条声明与快照一致。64 个已迁字段均找到消费点。
- 1111 个测试文件全部通过，8050 项通过，3 项因 Windows 文件权限、仅 Linux 的只读目录场景和本机原生模块已就绪而跳过。覆盖率为语句 99.40%、分支 98.05%、函数 99.06%、行 99.64%。9 个文件的 24 项压力测试全部通过，200 步用例总耗时 5265 毫秒。

## 2026-12-26 第五批结构优化

第四批的合并修复 `a2f0670e` 与结构迁移 `60034718` 已推送到 `origin/develop`，远端分支回读与本地提交一致。本批以 `60034718` 为基线。环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。依赖和锁文件未变。

### 第五批改动与复核

- [上下文组装](../src/kernel/context/contextAssembler.ts)、图片预算、消息裁剪和[压缩](../src/kernel/context/compaction/contextCompactor.ts)共 31 个文件归上下文模块。组合根通过[装配入口](../src/kernel/context/install/compaction.ts)使用压缩器。模型适配器和上下文共享[工具轮次配对](../src/kernel/util/api/toolRounds.ts)，不复制配对规则。
- `kernel-util` 从 195 个 TS 文件降到 164 个。对核心的运行时引用由 8 降到 0，仍有 1 处类型引用。原来的模块内调用改走公共入口，上下文对 `kernel-util` 的运行时引用从 33 增到 42。组合根对 `kernel-util` 的运行时引用由 57 降至 56，类型引用由 1 降至 0。
- [回归测试](../tests/unit/compactionInvariant.test.ts)复现宿主重复使用消息对象、改变工具参数时，新压缩器错误接受旧摘要的情况。两个弱引用表改由各压缩器独立持有。新实例会重新核对参数，强制重建与独立回放的消息、状态一致。同一实例内仍按对象身份复用，[工具参数改变时须替换数组](STATIC_REVIEW.md)。
- 仓内仅测试使用过确定性压缩器的静态委托，已移除该委托和模块级实例。未核实仓外对内部路径的直接引用。[两张文本缓存](../src/kernel/context/compaction/deterministicCompressor/compressionTextCache.ts)分别计量，条数和字符预算不变。[测试](../tests/unit/deterministicCompressorCache.test.ts)通过只读统计和实际计算次数验证命中、淘汰及超长键处理。
- 测试中 `as unknown as` 从 1016 处降至 1011 处。覆盖率豁免及上限从 318 条降至 [316 条](adr/ADR-008-coverage-evidence.md#豁免与后续调整)。变异测试的压缩目标路径随源码迁移，三个变异场景保持不变。

### 第五批验证

- 原工程 `npm test --` 传入 35 个相关测试文件。改动前 242 项通过，最终 245 项通过，两次均退出 0。修复前单跑 `npm test -- tests/unit/compactionInvariant.test.ts` 新增用例失败，退出 1。修复后 5 个文件的 37 项回归通过，退出 0。
- 首轮 `npm run verify` 在构建阶段主动停止，退出码 -1。复核发现静态委托只剩测试在用，移除后从头验证。
- 最终原工程 `npm run verify` 八个阶段整链退出码 0。3271 个源码文件无运行时环、含类型文件环、跨层违规或核心具体依赖。75 项一致性检查、16 个真实变异及删除守卫测试的反例通过。13 个公开入口、594 个符号和 2450 条声明与快照一致。
- 1111 个测试文件全部通过，8046 项通过，3 项因 Windows 文件权限、仅 Linux 的只读目录场景和本机原生模块已就绪而跳过。覆盖率为语句 99.40%、分支 98.04%、函数 99.06%、行 99.63%。9 个文件的 24 项压力测试全部通过，200 步用例总耗时 4142 毫秒。

## 2026-12-26 第四批结构优化

第三批分成 MCP 请求清理修复 `cad2a8ca` 和内核结构调整 `3bdd9a12`，已从 `origin/develop` 回读确认后者。本批以该提交为基线。环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。依赖和锁文件未变。

### 第四批改动与复核

- 文件写入、编辑和补丁工具使用同一个[三方合并器](../src/kernel/adapters/tool/fs/merge/textThreeWayMerge.ts)。[行和字符的差分与拼接](../src/kernel/adapters/tool/fs/merge/mergeEdits.ts)继续复用基础层的 LCS 表。两侧共同修改的行内容相同时只应用一次，字符级重叠保持拒绝。保留行尾、同位置插入、最多 8 个冲突和各自的矩阵上限。
- 旧实现将长数组展开成函数参数。字符级输入正好占 400,000 个矩阵单元时，插入 199,998 个字符会抛出 `RangeError`。现在顺序拼接，[字符用例](../tests/unit/textCharacterMerge.test.ts)验证预算边界和超限拒绝，[行级用例](../tests/unit/textThreeWayMerge.test.ts)验证 15 万行插入和跨多个编辑区间的冲突。Rust 只同步说明，行为由[原生对照](../tests/unit/mergeParity.test.ts)核对。
- [检索条数上限](../src/kernel/adapters/tool/memory/retrievalLimits.ts)由记忆工具共用。[候选过滤](../src/kernel/retrieval/retrievalPoisoningGate.ts)归上下文模块，评测和工具从该模块的公开入口使用。频谱和 `Spectrum` 类型归上下文引擎。原工具层的合并、候选过滤、频谱三个转发文件均已移除。
- `kernel-util` 的 TS 文件从 210 个降到 195 个。工具、上下文、评测对它的运行时引用分别由 146、37、14 降至 139、33、13。契约文件剩 830 个，321 个小于 500 字节，按[原分类口径](#契约微文件的复核范围)分别为同名公开声明 247 个、多个外部引用文件 60 个、仅一个 12 个、无引用 2 个。未核实仓外对内部路径的引用。
- [覆盖率豁免](adr/ADR-008-coverage-evidence.md#豁免与后续调整)及上限从 323 降至 318，未新增豁免。

### 第四批验证

- 原工程 `npm test --` 传入文件工具、合并与检索相关的 20 个文件。改动前 204 项通过，补充用例并修复后 209 项通过，两次均退出 0。中间单跑 `npm test -- tests/unit/textCharacterMerge.test.ts` 复现栈溢出，退出 1。
- `npm run eval:ablation` 退出 0。内置 60 个样本中，过滤后丢弃 60 个污染候选，召回率 recall@5 保持 1.00。该结果只覆盖内置样本。
- `npm run verify:types`、`npm run verify:static` 和 `npm run verify:surface` 均退出 0。新增原生对照后，首次 `npm run verify` 因原有条件跳过说明与对应测试分离而退出 1。补充说明后 `npm run test:hygiene` 退出 0。
- 第二次 `npm run verify` 在压力测试阶段退出 1。200 步会话计时 15,362 毫秒，超过 15,000 毫秒上限。未修改代码或阈值，单独执行 `npm run stress` 退出 0，该用例总耗时 8,965 毫秒。超时未再次复现，原因未确定。
- 最终原工程 `npm run verify` 八个阶段整链退出码 0。1111 个测试文件全部通过，8043 项通过，3 项因 Windows 权限、Linux 只读目录及原生模块可用性条件跳过。语句覆盖率 99.40%，分支 98.05%，函数 99.06%，行 99.64%。9 个文件的 24 项压力测试全部通过，200 步用例总耗时 6,562 毫秒。
- 架构检查核对 3269 个文件，运行时环、含类型环、跨层违规和核心具体依赖均为 0。75 项一致性检查确认 39 个预期失败，16 个变异全部检出。公开 API 快照维持 13 个入口、594 个符号和 2450 条声明。

## 2026-12-26 第三批结构优化

基线为 `767fe83f`，已从 `origin/develop` 回读确认。环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。依赖与锁文件不变。

### 第三批改动与复核

| 范围 | 行为与证据 |
| --- | --- |
| SDK 配置 | [启动快照](../src/kernel/composition/configSnapshotComposer.ts)按切片声明选取显式输入。新增上下文 7 项、审批 4 项、审计 2 项。缺省值不写回旧配置，显式关闭优先于环境。直接构建会拒绝非法开关与越界值，宿主在回执初始化前拒绝非法配置。[剩余 29 项](CONFIG_OWNERSHIP.md#sdk-可调字段的复核范围)继续分组处理 |
| MCP 请求体 | 在 `aborted` 监听器注册时抛错，原实现留下 `data`、`end`、`error` 三个监听器。现在经同一完成路径移除监听器并清理计时器。[回归测试](../tests/coverage/wave2/protocols-derive/mcpHttpSupport.coverage.test.ts)还验证断开与结束同轮发生时仅响应一次 |
| 调度 | [调度测试](../tests/unit/routineScheduler.test.ts)改由公开存储读写模拟过时快照、认领失败和执行后写盘失败，并让另一个调度器完成任务，验证旧结果不能覆盖新记录。部分旧租约与损坏文件用例仍会直接检查内部方法 |
| 进程终止 | [实例](../src/kernel/adapters/tool/shell/processTreeKiller.ts)接收平台与系统操作，保留 Windows 按 PID 同步、按句柄异步的差异。POSIX 进程组失败后按句柄或单 PID 回退。静态 I/O 例外剩 4 个。[覆盖率豁免](adr/ADR-008-coverage-evidence.md#豁免与后续调整)及上限从 327 降至 323 |
| 内部类型 | 诊断 2 个、持久化恢复 6 个、RPC 校验 1 个、自主任务 2 个迁回各自实现模块。效果状态仍沿用共享契约。TS 契约文件从 842 个降至 831 个。322 个小于 500 字节的文件中，同名公开声明 247 个、多个外部源码引用文件 61 个、仅一个 12 个、无引用 2 个。沿用[首批分类限制](#契约微文件的复核范围)，未核实仓外对内部路径的引用 |
| 测试断言 | 按 TS 语法树统计，测试内双重类型断言由 1054 处降至 1016 处，其中 73 处紧接属性访问。属性访问仍须逐条判断是否涉及私有实现 |

### 第三批验证

- 改动前 `npm test --` 按范围传入 13 个文件，132 项通过，退出 0。新增 MCP 失败场景后，单文件 1 项失败、13 项通过，退出 1。修复后同一文件 14 项通过，退出 0。配置切片接入前新增检查有 2 项失败，接入后配置和相关模块 17 个文件共 157 项通过，退出 0。
- 进程相关的 9 个文件在迁移前后均为 130 项通过。调度测试调整后 29 项通过。以上 `npm test --` 命令均退出 0。
- 内部类型迁移后，`npm run arch:check` 报依赖快照过期。已按原命令刷新架构、模块和配置表。`npm run verify:types`、`npm run verify:static`、`npm run verify:surface` 均退出 0。接口快照维持 13 个入口、594 个符号和 2450 条声明，配置检查确认 61 个不同的切片及关联字段名均有读取点。
- 首轮原工程 `npm run verify` 退出 1。MCP 标准输入输出测试的子进程替身缺少 `execFileSync`，在加载宿主进程服务时失败。单独运行该文件复现后补齐替身，并断言未调用同步命令。单文件复测 6 项通过，`npm run test:fast` 59 项通过，均退出 0。
- 再次执行原工程 `npm run verify`，八个阶段整链退出码 0。3272 个源码文件的运行时环、含类型环、跨层违规和核心具体依赖均为 0。75 项一致性检查确认 39 个预期失败，16 个变异全部检出。1111 个测试文件全部通过，8038 项通过，3 项按环境跳过。语句 99.40%，分支 98.02%，函数 99.07%，行 99.64%。压力测试 9 个文件、24 项通过。
- Windows 跳过文件权限和 Linux 只读任务目录两项测试。本机原生模块可用，另跳过原生模块不可用时的回退测试。

## 2026-12-26 第二批结构优化

对照提交为 `2359597a`，已从 `origin/develop` 回读同一提交。环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。原工程依赖及锁文件保持不变，临时文件及 npm 缓存位于工程外。

### 行为与边界

| 范围 | 改动与证据 |
| --- | --- |
| 配置与启动 | [启动装配](../src/kernel/bootstrap/attestKernelAssembler.ts)先校验配置，再打开回执和宿主资源。独立的 [RuntimeConfigInstaller](../src/kernel/config/runtimeConfigInstaller.ts)复用快照，延迟就绪的端口单独传入。装配类最长方法由 142 行降至 96 行，类体由 444 行变成 445 行 |
| 可调字段 | 代理 4 项、记忆 2 项、文件外溢 2 项、回合追踪 1 项共用启动解析。SDK 可调字段直接对应切片的数量由 14 提高到 23。其余 42 项已按[输入检查方式](CONFIG_OWNERSHIP.md#sdk-可调字段的复核范围)分组 |
| 进程与存储 | [四个工具类](STATIC_REVIEW.md#责任归属)改为实例。用例覆盖 Windows 终止命令与 POSIX 进程组、控制台超时、归档内容不符、空间不足、源文件消失、同步与异步写入重试、插件目录恢复和补丁恢复 |
| 契约 | 7 个健康详情移出 contracts，其中 3 个简单结构在使用点声明。A2A 任务归协议，trace 过滤条件并入查询请求。共 842 个契约文件，小于 500 字节的 329 个中，247 个有同名公开声明，61 个有多个外部源码引用文件，19 个仅一个，2 个无外部源码引用文件。沿用[首批分类限制](#契约微文件的复核范围)，未验证仓外内部路径导入 |
| 白盒测试 | 原子写入和进程测试不再直接调用私有方法或替换进程全局平台。测试中双重类型断言由 1061 处降至 1054 处，其中 76 处紧接属性访问。属性访问也可能是公开方法，仍需逐条判断 |
| 覆盖率豁免 | [三处撤销依据](adr/ADR-008-coverage-evidence.md#豁免与后续调整)已登记。上限同步降到 327，失效索引为 0 |

### 第二批验证

- 改动前，`npm test -- <目标测试文件>` 两组分别通过 140 和 64 项，退出码均为 0。[SDK 新增反例](../tests/contract/sdkConfigValidation.test.ts)单独运行时，首次在原实现观察到非法配置仍读取一次回执签发方，退出码 1。调整后读取次数为 0。迁移时还保留了既有 `config.<字段>` 错误路径断言。
- 改动后，配置与启动、归档与命令、插件与巡检、原子写入四组分别通过 109、145、96、69 项，退出码均为 0。各组有重复用例，按全量测试结果统计总数。
- `npm run verify:types`、`npm run verify:surface` 与 `npm run drift:check` 均退出 0。API 快照仍为 13 个入口、594 个符号、2450 条声明。配置检查确认 48 个不同的切片及关联字段名均有读取点。
- 原工程 `npm run verify` 整链退出码 0。3269 个源码文件的运行时环、含类型环、跨层违规和核心具体依赖均为 0。75 项一致性检查确认 39 个预期失败，16 个变异全部检出。覆盖率测试 1111 个文件，8035 项通过，3 项跳过。语句 99.40%，分支 98.02%，函数 99.08%，行 99.64%。压力测试 9 个文件、24 项通过。
- Windows 下未覆盖 POSIX 读权限和 Linux 只读目录的两个场景。原生模块已加载，未运行模块不可用的降级用例。与首批的三项跳过条件一致。
- `npm run test:fast` 的 10 个文件、58 项测试通过，Vitest 用时 10.85 秒，退出码 0。计时仅代表本机这次运行。

本批属于结构调整。最近的本地合并记录无法提供连续 2 至 3 个真实功能或扩展 PR 及性能对照。阶段 6.3 仍按[真实功能 PR 复核](#真实功能-pr-复核)验收。

## 2026-12-26 结构优化复核

与 `21b032fd` 对照，环境为 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。依赖版本与两个锁文件的安装记录一致。改动前用 `npm test -- <目标测试文件>` 记录 16 个文件的 218 项行为。改动后分别核对配置、存储与启动审计相关用例，三组为 224、96、143 项，退出码均为 0。各组存在交集，不能累加成全仓测试数。

| 类 | 改动前类体行数 | 当前类体行数 | 拆出的职责 |
| --- | ---: | ---: | --- |
| AttestKernel | 665 | 607 | [读取当前能力和安全设置](../src/kernel/bootstrap/kernelCapabilityReader.ts) |
| AttestKernelAssembler | 491 | 444 | [选择遥测端口](../src/kernel/bootstrap/telemetryInstaller.ts)，显式关闭优先 |
| AuditBundles | 642 | 586 | [执行图复核](../src/kernel/receipts/auditBundle/auditBundleGraphVerifier.ts)，先处理畸形图，再比对会话与签名计数 |
| AuditLog | 624 | 549 | [读取审计窗口](../src/kernel/receipts/auditLog/auditWindowReader.ts)，保留分段顺序与坏行信息 |
| AcpServer | 611 | 498 | [审批展示与记忆规则](../src/protocols/acp/acpPermissionPrompt.ts)，按完整参数识别请求，只有展示预览可以截断 |

行数由 `GodClassCheck.scan` 统计。全仓最大类 627 行，方法数上限与最长方法上限仍为 24 和 148。本次验证对象为原工程工作树，依赖和锁文件未改动。临时目录及 npm 缓存位于工程外。

原工程 `npm run verify` 八个阶段执行完毕，整链退出码为 0。

- 类型、边界、构建及静态检查通过。3266 个源码文件中，运行时环、含类型的文件环、跨层违规和核心对具体实现的依赖均为 0。
- 一致性检查 75 项，确认了 39 个预期失败。16 个变异均被测试检出，移除守卫测试的反例也通过。
- 覆盖率测试 1111 个文件，8031 项通过，3 项按原条件跳过。语句 99.40%，分支 98.02%，函数 99.07%，行 99.64%。Windows 未运行 [POSIX 读权限](../tests/unit/readFileToolContract.test.ts)和 [Linux 只读目录](../tests/coverage/core/longHorizonProtocol.coverage.test.ts)两项。本机原生模块可用，跳过[不可用时的降级](../tests/coverage/core/nativeKernel.coverage.test.ts)。
- 压力测试 9 个文件、24 项通过。公开入口快照的 13 个入口、594 个符号和 2450 条声明一致。11 个模块的文档检查、配置消费检查与静态 I/O 检查通过。
- 这是结构调整的本机结果。尚无连续真实功能 PR 的改动范围和性能对照，阶段 6.3 仍待验证。

### 测试分层与双重类型断言

`npm run test:fast` 选择启动配置、运行端口失败、事件顺序、回放、回执、沙箱和审批相关用例，沿用同一份 Vitest 配置及文件隔离。插件动态装载与 Windows 命令查找测试优先使用测试进程的临时目录。Windows 临时目录包含非 ASCII 字符时，保留已有的兼容路径。完整验证继续运行全部测试，未修改原有覆盖率阈值。

| 同机单次测量 | 文件 | 通过 | Vitest 耗时 | 退出码 |
| --- | ---: | ---: | ---: | ---: |
| `npm run test:fast` | 10 | 55 | 11.85 秒 | 0 |
| `npm run test:fast -- --shard=1/2` | 5 | 21 | 7.61 秒 | 0 |
| `npm run test:fast -- --shard=2/2` | 5 | 34 | 11.82 秒 | 0 |

按文件名比对，两片没有交集，并集和整组相同。串行两片共 19.43 秒，本机保留单次运行。尚未测量多机并行收益。全量覆盖率运行耗时 641.36 秒，Vitest 为每个文件启动独立进程，平均启动约 615 毫秒。并发启动的耗时不能直接相加。跨文件复用进程会共享模块状态，本轮保留隔离，未把工具预估值当作实测提速。

用 TypeScript 语法树统计，测试中仍有 1061 处先断言为 `unknown` 再转换类型的表达式。按目标类型分为具名类型引用 788 处、内联对象类型 160 处、构造器 7 处和其他 106 处。这个数包含 HTTP 请求替身和刻意构造的非法输入，不能直接当成私有成员访问次数。

- [调度测试](../tests/unit/routineScheduler.test.ts)有读取内部存储和替换生命周期方法的用例。优先通过调度入口观察写入、取消和重启，必要时由实例接收可控的存储与时间依赖。
- [MCP HTTP 测试](../tests/coverage/wave2/protocols-derive/mcpHttpSupport.coverage.test.ts)有把请求替身视为完整 HTTP 对象的用例。先确认实际读取的头字段，再判断是否可缩窄入参。
- 7 处构造器断言涉及 SelfVerifyPolicy、PackStaticScanner、AgentStepAssembler、HashChainSequenceVerifier、WasmMemoryLimits、AssetPackCodec 和 Shape。对纯计算类应先验证公开行为，不能通过新增覆盖率豁免消除断言。

### 契约微文件的复核范围

使用 `SourceGraph` 和 `SourceDependencies` 核对当前源文件，运行时和类型引用一并统计。对每个小于 500 字节的 contracts 文件，先查公开声明快照中的同名声明，再沿契约内部的反向导入查找实际源码使用文件。文件数按路径去重，未统计仓外消费者。名称相同可能是不同声明，单个使用文件也可能提供公开端口。已确认 Candidate、LspPosition、ToolHookContext 和 FileSnapshot 在其他源码文件内有同名声明。以下数字只用于筛选复核对象。

| 分类 | 文件数 | 处理 |
| --- | ---: | --- |
| 有同名公开声明 | 247 | 保留，变动前核对公开签名及类型来源 |
| 至少两个 contracts 以外的源码文件引用 | 61 | 核对实际模块边界，优先保留共享端口 |
| 一个 contracts 以外的源码文件引用 | 25 | 已按下表核对直接使用点和转导出，转导出的下游不计入文件数 |
| 没有匹配到 contracts 以外的源码文件 | 3 | 保留向量检索的结果类型，另有两个 trace 查询类型待确认用途 |

| 单文件引用的类型 | 数量 | 复核结果 |
| --- | ---: | --- |
| 预算、插件、回执、沙箱、会话的健康详情 | 5 | [KernelSentinel](../src/kernel/bootstrap/kernelSentinel.ts) 的私有方法构造详情。适合与上下文及遥测详情按同一职责迁移 |
| A2aTask | 1 | [A2aTaskService](../src/protocols/a2a/a2aTaskService.ts) 保存任务并返回快照。迁至协议模块时需保留[测试](../tests/unit/a2aTaskService.test.ts)验证的响应结构 |
| GoalRunnerOptions、GraphSummary、ProviderPreset、McpStdioServerOptions | 4 | 实现文件再次导出了类型。例如 McpConnectorOptions 通过传输实现取用并扩展选项。迁移前需核对转导出的消费者 |
| DoctorCheck、DoctorReport、RpcValidationIssue | 3 | 诊断构建器及 RPC 校验器向调用方返回的结果。按返回结构一起评估 |
| DurableResumeRequest、DurableResumeReport | 2 | [恢复守卫](../src/kernel/core/durable/durableResumeGuard.ts) 的入参和返回值。保留恢复决策的边界 |
| EffectEntry、EffectIntent、EffectResult、EffectReconciliation | 4 | [效果日志](../src/kernel/adapters/storage/effectJournal.ts) 的记录与对账结果。变更前需验证旧记录可读和重放行为 |
| CronSchedulePort、CronNextRun、CronValidation、RoutineRetryOptions | 4 | [调度配置](../src/contracts/ports/schedule/routineSchedulerOptions.ts) 允许注入调度端口和重试参数。保留替换边界 |
| TraceEntry、ToolResourceDomainBinding | 2 | 分别是 trace 查询端口的返回元素和工具资源表的值类型，由契约间接引用 |

无外部源码引用的三项中，[VectorSearchHit](../src/contracts/ports/context/vectorStorePort.ts) 是向量检索的返回元素，有[端口测试](../tests/unit/vectorStorePort.test.ts)。`TraceReadRequest` 在首批继承 TraceFilter，第二批已将仅供该查询使用的过滤条件并入请求。在 `src` 和 `tests` 中未找到其他具名引用，已更正[接线记录](WIRING.md)。首批保留了这两个类型，仓外引用未验证。第八批已移除该请求和配套的 `TraceReadResult`。

观测属性归并类型已按真实使用点移至 [AttributeCoalescer](../src/kernel/observability/attributeCoalescer.ts)，只使用一次的返回结构在方法签名内声明。

## 模块责任与依赖基线

2026-12-23 在 `1272cadc` 基础上清除最后两类存量引用，下表按 `b59b5b36` 上本轮工作树的依赖图复核。[ADR-001](adr/ADR-001-module-map-and-core-isolation.md) 规定依赖方向，[扫描规则](../scripts/lib/moduleDependencyMatrix.ts)确定文件归属。下表前 11 行是能力和基础模块，后 6 行是组合、契约、环境、共享配置、旧工具和通用入口。跨模块引用由引用方负责消减。

仓库没有指定个人的 `CODEOWNERS`。表中按维护职责分工，跨模块争议交架构负责人。可用 `git log -1 --format="%h %an" b6c05dfa -- src/kernel/core` 追溯改动。该目录、`src/foundation` 和 `src/index.ts` 当时的最近提交作者均为 `longlong`，对应 `b6c05dfa`、`bdebbf73`、`487643fa`。提交记录仅作联络线索。

| 模块 | 主责岗位 | 复核范围 | 跨模块引用<br>运行时 / 类型 | 配置<br>用户 / 派生 / 文件独有 | 静态例外<br>类 / 混合类成员 |
| --- | --- | --- | ---: | ---: | ---: |
| [基础层](modules/foundation.md) `foundation` | 基础原语维护者 | 纯计算与值类型，只能依赖基础层 | — | — | — |
| [回合执行](modules/runtime-core.md) `runtime-core` | 运行时维护者 | 会话、回合、单步端口与取消 | 98 / 374 | 3 / 0 / 0 | — |
| [模型访问](modules/model-access.md) `model-access` | 模型接入维护者 | 模型注册、协议编解码、传输和计费 | 69 / 43 | 17 / 2 / 6 | — |
| [工具执行](modules/tools.md) `tools` | 工具包维护者 | 工具声明、安装与执行配对，权限判决交给策略端口 | 318 / 444 | 15 / 6 / 0 | 2 / 17 |
| [上下文记忆](modules/context-memory.md) `context-memory` | 上下文维护者 | 检索、嵌入、记忆、共享索引与释放 | 94 / 117 | 18 / 4 / 0 | 0 / 3 |
| [策略安全](modules/policy-safety.md) `policy-safety` | 安全策略维护者 | 审批、沙箱、出站访问和缺依赖拒绝 | 116 / 223 | 28 / 5 / 1 | 2 / 5 |
| [审计回执](modules/audit-receipts.md) `audit-receipts` | 审计维护者 | 回执签发、验证、锚定和必需观察失败传播 | 102 / 257 | 4 / 0 / 0 | 0 / 1 |
| [存储恢复](modules/persistence.md) `persistence` | 存储维护者 | 事件持久化、会话恢复与外溢存储 | 49 / 50 | 5 / 1 / 2 | 0 / 1 |
| [扩展自治](modules/extensions-autonomy.md) `extensions-autonomy` | 扩展维护者 | 插件注册、技能、子任务和工作进程 | 182 / 294 | 12 / 4 / 1 | 0 / 8 |
| [协议宿主](modules/protocols-host.md) `protocols-host` | 宿主维护者 | 协议适配、工作台、鉴权和宿主端口 | 121 / 294 | 5 / 0 / 2 | — |
| [评测运维](modules/evaluation-ops.md) `evaluation-ops` | 评测维护者 | 观测、评测、维护和计量端口 | 48 / 116 | 1 / 0 / 0 | 1 / 2 |
| [组合与启动](../src/kernel/composition) `composition` | 启动配置维护者 | 输入校验、配置快照、模块清单与装配顺序 | 456 / 373 | 2 / 0 / 3 | 0 / 4 |
| [跨模块契约](../src/contracts) `contracts` | 端口消费方维护者 | 只保留共享契约，由消费方复核变更 | — | — | — |
| [环境入口](../src/kernel/config/kernelEnv.ts) `environment` | 启动配置维护者 | 环境快照和子进程环境 | 2 / 1 | — | — |
| [共享配置](../src/kernel/config/schema) `config-schema` | 启动配置维护者 | 字段结构与限额规则 | 2 / 4 | — | — |
| [旧工具层](../src/kernel/util) `kernel-util` | 共用设施维护者 | 进程、文件等通用设施，逐项迁回所属能力 | 66 / 58 | — | 11 / 7 |
| [通用公开入口](../src/index.ts) `entry` | 架构负责人 | 审核已发布符号、包导出和兼容期 | 211 / 149 | — | — |
| **合计** | | | **1934 / 2797** | **110 / 22 / 15** | **16 / 48** |

横线代表这一组均为零。按[依赖矩阵](ARCHITECTURE.md#模块依赖矩阵)逐行汇总跨模块出边，类型与运行时分列。同一来源、目标和类型只算一次。[配置字段表](CONFIG_OWNERSHIP.md)按顶层字段主责计数，40 个与用户字段同名的文件键不重复计入。[静态清单](STATIC_REVIEW.md)只按登记范围计数，混合类按成员逐个计算。

**文件和模块的循环依赖均已清零。** [拆环复核](#63-拆环复核)记录各项依赖方向和迁移依据。

[逐条存量](../scripts/module-dependencies.baseline.txt)已清空。运行时核心只能依赖自身、基础层与契约，基础层只能依赖自身。静态导入、动态导入与类型引用都受检。

## 模块变更评审

提交人按[主责岗位](#模块责任与依赖基线)在[合并请求模板](../.github/pull_request_template.md)列出受影响的模块，填入实际复核人、意见和评审链接。未收到意见时保留“待确认”。模板用于记录人工评审，仓库中未配置按个人账号分派的 `CODEOWNERS`。

| 变更范围 | 由谁复核 | 复核依据 |
| --- | --- | --- |
| 模块内部实现 | 该模块主责岗位 | [模块手册](modules/README.md)中的不变量、失败路径及模块测试 |
| 跨模块端口或公开入口 | 提供方与受影响的消费方共同复核。共享契约由端口消费方牵头，通用包入口由架构负责人复核 | 对照调用点、类型和可观察行为，附[接口变更记录](#接口变更记录)及消费者契约 |
| 审批、权限、签发或必需观察者 | 相关模块另请安全策略或审计维护者复核 | 缺依赖时拒绝、失败传播和执行顺序。涉及回执时核对规范字节与锚定 |
| 提供方、工具或协议扩展 | 对应能力维护者与安装方 | 按[三项扩展演练](API_CONSUMERS.md#三项扩展演练)核对安装、隔离、拒绝、清理及实际改动范围 |

架构负责人每次发版前复核[依赖存量](../scripts/module-dependencies.baseline.txt)、[静态例外](STATIC_REVIEW.md)、[配置兼容项](CONFIG_OWNERSHIP.md)及[性能与行为趋势](PERFORMANCE_BASELINE.md)。在发布评审中列出本次清除项、继续保留的理由、责任人及下一次复核或删除条件。

## 接口变更记录

在合并请求中逐项写明稳定 SDK、扩展接口或内部契约的入口、符号、旧用法与新用法。签名未变时也要检查默认值、权限、错误码、取消、顺序和关闭语义。对外变化同步到 [CHANGELOG 的 Unreleased](../CHANGELOG.md#unreleased)，破坏性变化按[发布约定](RELEASE.md#1-版本策略)标明 **BREAKING**。稳定入口按[签名检查说明](API.md#22-顶层公开面)复核差异。子路径和运行行为另用消费方测试确认。

**记录示例**。提交 `487643fa` 在 [`/embed`](../src/embed.ts) 增加 `A2aProtocol`、`A2aCardVerifier` 和类型 `A2aAgentCard`。宿主维护者核对[导入迁移的历史对照](API.md#已退役入口alpha66-之后)（原表已删除），消费方核对[协议与名片验证](../tests/contract/a2aProtocolContract.test.ts)。原 `/protocols` 导入的历史兼容期安排（相关源码已删除）。到期后先复核[使用方](API_CONSUMERS.md#宿主接入)再决定删除，直接构造服务端的宿主仍用原入口。过渡期用[入口兼容测试](../tests/coverage/wave4/receipts-evolution/zero/rootEntries.zero.test.ts)确认两个入口共用同一实现。这里记录可复现的差异，不推定历史审批人。

## 门禁评审

每次新增或修改检查，先给出一个现有检查会放过的真实回归和一个应通过的相邻改动。说明改名或迁移文件后是否仍能检出，优先补强现有检查。提交人记录执行命令、同环境新增耗时、日常维护动作、误报处理、维护者和退出条件。缺少前后对照时标明耗时未知，不能把整套测试的时长当作增量。

例如 `npm run api:check` 防止符号总数不变时改变参数可选性或重载顺序。它按 `package.json#exports` 的 13 个显式源码入口（顶层与 12 个具名子路径）跟踪公开声明，内部文件移动后仍能比较签名，入口增删或任意出口签名漂移即失败。[正反例](../tests/unit/publicSignatures.test.ts)覆盖私有实现变化、公开签名变化、同名声明区分与子路径入口增删；[快照检查](../tests/unit/apiSurfaceGate.test.ts)还覆盖缺失清单、通配转发与不自动改写快照。维护成本包括运行 TypeScript 声明分析、人工解释签名差异及复核[快照](../scripts/api-golden.json)。编译器升级产生差异时由架构负责人核对消费者后再决定是否更新。仅在替代检查能覆盖这些反例时退役原检查。

2026-12-23 在原工程使用 Node 24.22.1、npm 11.19.1 和 TypeScript 7.0.2，单独运行 `npm run api:check` 用时 17.45 秒，核对 60 个符号和 613 条声明，退出 0。这是一次完整检查的耗时。2026-12-26 扩展为 13 个显式源码入口后，在同环境单独运行 `node scripts/apiSurface.ts --check` 用时 13.84 秒（13 入口、594 个导出符号、2450 条声明），仍是一次完整检查的耗时；没有同环境旧版对照，增量耗时未知。

## 历史复核

原审计使用 `93ebd836` 和当时的未提交改动，无法仅凭该提交精确恢复。后继提交 `c11f16a1` 相比它改动了 18 个源码文件。`c11f16a1`、`65e1542f` 和 `7a1600de` 的 `src` 树相同，均为 `88da3059`，选择标准更新后的 `7a1600de` 复核当时的干净版本。

在 Windows 上使用 Node 24.22.1、npm 11.19.1。各历史版本分别用 `git archive` 在仓库外解包，核对 `package-lock.json` 的 Git 对象均为 `195f8eac` 后，共用当前安装的依赖。在每份副本根目录运行该版本自己的脚本。以下退出码仅对应列明的检查，未重跑各历史版本的完整验证。`7a1600de` 与 `b6c05dfa` 的同机对照另见[性能与行为基线](PERFORMANCE_BASELINE.md)。

| 提交 | 按顺序运行的 npm 脚本 | 复核结果 | 整链退出码 |
| --- | --- | --- | ---: |
| `7a1600de` | `arch:check`、`drift:check` | 架构扫描 2955 文件，源码体量统计 2954 个文件、201556 行、968 个导出类，符合[原方案第 9.2 节](../ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md)的复核数字 | 0 |
| `cf0f71ce` | `arch:check`、`config:consumer:check`、`impure:static:check`、`drift:check` | [待办](OPTIMIZATION_BACKLOG.md)初始盘点，架构扫描 3073 文件，19 个切片字段有消费点，52 个 I/O 类、10 个可变字段，20 项指标通过 | 0 |
| `df3a7f7e` | `impure:static:check`、`config:consumer:check`、`arch:check` | 静态初查 52 个 I/O 类、10 个可变字段，19 个切片字段有消费点，架构扫描 3075 文件 | 0 |
| `82df68b6` | `arch:check`、`config:consumer:check`、`impure:static:check` | 架构扫描 3103 文件，37 个切片字段有消费点，16 个 I/O 类、49 个混合类成员、0 个可变字段 | 0 |

`b6c05dfa` 的架构扫描含 3135 个文件，体量统计为 3134 个，前者还包含 [Worker 入口](../src/kernel/plugin/worker/pluginWorkerMain.mjs)。跨版本只比较同口径的指标。新扫描器读取 `moduleOf` 声明，直接扫描 `82df68b6` 的旧清单会报“未读到任何模块依赖声明”。因此只给出当前模块矩阵，不把缺失的历史指标记成零。

## 验证记录

### 阶段 6.2 原工程验收

2026-12-23 在 Windows 原工程的工作树（基于 `b6c05dfa`，含未提交改动）执行 `npm run verify`，使用 Node 24.22.1、npm 11.19.1、TypeScript 7.0.2 和 Vitest 5.1.2。最终一次使用默认并行设置，15:38:08 至 15:59:29，整链退出 **0**。这是一次成功运行的耗时，未合并[隔离副本的性能样本](PERFORMANCE_BASELINE.md)。

| 原工程检查 | 结果 |
| --- | --- |
| 类型、静态、构建 | 通过。未修改产品源码、验证脚本、覆盖率范围、阈值或豁免 |
| 一致性、变异 | 75 项一致性检查通过，确认 39 个预期失败。16 个变异全部被检出，移除守卫测试的反向检查通过 |
| 常规测试 | 1110 个文件，8002 项通过、3 项按条件跳过，耗时 995.80 秒 |
| 全源覆盖率 | 语句 99.41%，行 99.64%，函数 99.08%（8973/9056），分支 98.04%（33032/33691） |
| 压力、公开面 | 9 个文件的 24 项压力测试全部通过，耗时 33.59 秒。SDK 快照 60 个符号、613 条声明一致，配置、视图和静态检查通过 |

**本轮补测**。7 个文件的 46 项定向测试通过。新增[SDK 配置契约](../tests/contract/sdkConfigValidation.test.ts)，复核[安全档位](../tests/unit/config/configSnapshotComposer.test.ts)、[宿主快照隔离](../tests/unit/hostFacadePorts.test.ts)、[语言服务并发首用与关闭](../tests/coverage/adapters/lspAdapters.test.ts)、[媒体取消](../tests/unit/mediaDomain.test.ts)、[锚定与验签拒绝](../tests/unit/rekorV2AnchorAdapter.test.ts)和[信任根时间边界](../tests/unit/tufTrustRootResolver.test.ts)。[模块手册](modules/README.md)已同步顶层契约测试引用数。

**既有契约**。全量运行还覆盖[沙箱拒绝](../tests/unit/sandboxFailClosed.test.ts)、[多实例并发写入](../tests/stress/instances.stress.ts)、[压缩字节一致](../tests/contract/compactionDeterminism.test.ts)与[重建](../tests/unit/compactionReconstructor.test.ts)、[回执链](../tests/contract/receiptChain.test.ts)、[MCP](../tests/contract/mcpProtocolMatrix.test.ts)、[A2A](../tests/contract/a2aProtocolContract.test.ts)、[AG-UI](../tests/unit/agUiConformanceVerifier.test.ts)、[ACP](../tests/integration/acpStdioKernel.test.ts)及[工作台](../tests/contract/workbenchBridge.test.ts)。本机跳过 Windows 不适用的文件权限用例、仅 Linux 的只读任务目录用例，以及原生模块可用时不适用的降级用例。

**中间结果**。补测前按全源生成明细，7994 项通过，函数和分支未达标，退出 1。仅跑上述 7 个文件生成明细时未达到全仓门槛，退出 1。前两次完整验证在不同文件连续超时后手动停止（均为 −1），相关 8 个文件分两批复测，47 项和 41 项均通过。随后临时设置 `VITEST_MAX_WORKERS=1`，两个包外子进程失败，模块索引也已过期，整链退出 1。更新索引后这两个测试文件的 9 项全部通过，最后按默认设置重跑整链。

### 阶段 0.1 历史验证

原工程使用与历史复核相同的 Node 与 npm，安装记录和锁文件均为 TypeScript 7.0.2、Vitest 5.1.2。

- **已推送的 `b6c05dfa`**。提交前验证的暂存树与提交树相同（`1e143b3d`）。`npm run verify` 通过类型、静态、构建、一致性与变异检查，在覆盖率阶段退出 1。7992 项通过、2 项失败、3 项跳过，用时 587.79 秒（仅覆盖率阶段）。压力和公开面检查未执行。
- **干净提交复现**。`npm test -- tests/unit/contractTestImports.test.ts tests/coverage/wave6/adapters/configEvents.coverage.test.ts` 退出 1，同两项失败。两份工具包测试越过契约测试的公开导入边界。回执刷新测试匹配外层错误文本，实际原始错误已保存在 `cause`。
- **复测范围**。保留两份测试的文件内容，将内部工具包安装判据归到[单元测试](../tests/unit/toolPackages.test.ts)，经真实宿主的工具执行归到[集成测试](../tests/integration/toolPackageExtension.test.ts)。[回执测试](../tests/coverage/wave6/adapters/configEvents.coverage.test.ts)同时验证错误类型、错误码、发生阶段、原始原因和下游未执行。未修改产品实现、导入门禁或覆盖率阈值。
- **修正测试后**。同一原工程再次执行 `npm run verify`，1109 个测试文件全部通过，7994 项通过、3 项跳过，覆盖率阶段用时 609.43 秒。语句 99.26%、行 99.53%，函数 98.74% 低于 99%，分支 97.89% 低于 98%。整链退出 1。
- **补查**。更正静态清单的责任字段后，单独运行下列检查，整链退出 0。24 项压力测试通过，配置表、静态清单、架构、模块文档和预算检查通过。完整验证的结论仍按上一行记录。

```sh
npm run stress && npm run verify:surface && npm run arch:check && npm run docs:modules:check && npm run drift:check && git -c core.safecrlf=false diff --check
```

两次完整验证从日志创建到最后写入分别约 773 秒和 800 秒，均在覆盖率阶段结束。第二次运行期间另有历史归档检查。这两个时长仅供排查，性能对照另见[性能与行为基线](PERFORMANCE_BASELINE.md)。

## 阶段 6.3 架构验收

**暂不转入常规维护。** 按[优化方案](../ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md)第 14.3 节，从 `690674de` 首次复核到 `b59b5b36` [清零最后两类存量引用](#运行时核心与基础层解耦)，再到 `8f2673e2` 通过完整验证，以下五项已有本轮证据。最后一项还缺连续 2 至 3 个真实功能或扩展 PR 的对照记录。具体分工见[后续工作](OPTIMIZATION_BACKLOG.md#后续工作)。

| 条件 | 本轮判定与证据 |
| --- | --- |
| 模块边界 | **无环，跨模块内部路径已清零**。3,273 个文件的运行时图和合并类型后的图均无环。核心对受限实现的直接依赖为 0。[模块矩阵](ARCHITECTURE.md#模块依赖矩阵)保留入口及其转发边。 |
| 配置单源 | **已迁范围通过**。[字段表](CONFIG_OWNERSHIP.md#字段复核基线)核对了 110 个可写字段与 22 个派生字段，37 个已迁字段均有消费者。核心未发现直接读取环境的调用。安全档位、缺省与非法值见 [6.2](#阶段-62-原工程验收)。[HTTP 与预览的 8 项限额](CONFIG_OWNERSHIP.md#内核限额契约)已验证 SDK 交付、环境覆盖和上下界。实际服务端执行效果不在内核验证范围内。 |
| 静态状态 | **插件计数隔离通过**。按加载器持有计数器，独立计数不读进程汇总，测试已移除静态清空依赖。进程诊断、缓存、编号和资源释放逐项见[隐藏状态](STATIC_REVIEW.md#隐藏状态)。 |
| 模型、工具、协议 | **演练通过**。[三项扩展](API_CONSUMERS.md#三项扩展演练)共 4 个实现与测试文件，5 项测试通过。核心、中央配置与注册表均未改动。模型和问答协议从包外调用，目录工具包在仓内经真实宿主执行。 |
| 公开接口与质量门禁 | **公开入口已收敛**。SDK 快照 60 个符号、610 条声明一致；四个旧公开子路径及对应导出已删除，最终保留 14 条 exports。2026-12-25 的入口、配置、静态 I/O、大文件拆分与 CR 结构修复完成完整验证：1110 个测试文件、8025 项通过、3 项跳过，语句 99.40%、分支 98.02%、函数 99.07%、行 99.64%，16 个变异全部检出，24 项压力测试通过，退出 0。旧入口记录见[退役清单](API_CONSUMERS.md#已退役入口)。 |
| 真实变更成本与性能 | **符合条件的样本为 0**。见[真实功能 PR 复核](#真实功能-pr-复核)。[两轮复测](PERFORMANCE_BASELINE.md#8f2673e2-慢回合复测)中长会话 p95 的变化方向相反，首回合前的堆占用均增加约 52 至 59 KiB。后续对照需分别观察启动和会话增长。 |

### 真实功能 PR 复核

2026-12-24 首次核对 20 个 PR。2026-12-28 再用 `git ls-remote --refs origin 'refs/pull/*/head'` 取得 21 个 PR 引用，在工程外逐一核对提交、父提交、作者和变更文件。按实际功能计数，未使用 PR 的开关状态推断变更内容。

| 范围 | 核对结果 | 验收判断 |
| --- | --- | --- |
| [PR #1](https://github.com/mylong227/attestkern-kernel/pull/1) | 2026-12-03 工作流步骤绑定独立工作区。`51cf2d03..dd2954f8` 改动 10 个文件，新增 7 个测试，核心、中央配置和装配目录均未改动。 | 早于本轮架构改造，无法证明改造后的成本。 |
| PR #2 至 #20 | 19 个 Dependabot 更新，涉及 4 个 Rust 依赖、6 个 npm 依赖更新或更新组、9 个 GitHub Actions 更新。核对的文件限于依赖清单、锁文件与 CI 工作流。 | 没有新增业务能力。 |
| [PR #21](https://github.com/mylong227/attestkern-kernel/pull/21) | 2026-12-28，Dependabot 更新开发依赖。`8f2673e2..7ad01bab` 仅改动 `package.json` 和 `package-lock.json`。 | 不计入功能或扩展样本。 |
| `b59b5b36..8f2673e2` | 直接提交的架构调整涉及 108 个文件，其中 `src/kernel/core` 1 个、`src/kernel/config` 7 个、`src/kernel/composition` 5 个。 | 涉及核心与中央装配，作为本轮验证基线保留。 |

截至 `develop` 的 `dfeb909a`，[第二十批验证](#第二十批验证)已确认 3,262 个文件无依赖环，87 个已迁配置字段均有消费者，静态 I/O 例外清零。符合条件的真实功能 PR 仍为 **0 个**，尚无法比较连续功能变更的成本与性能。

收到真实功能 PR 后，按[评审模板](../.github/pull_request_template.md)记录链接、对照提交和改动范围。对照版与变更版都保留原工程验证耗时，按[同机采样方法](PERFORMANCE_BASELINE.md#样本与判读)比较冷启动、回合和内存。只有连续样本足以判断变更成本时，才更新最终验收结论。

### 提交前完整验证

2026-12-24 在 Windows 原工程对 `8f2673e2` 的暂存内容运行 `npm run verify`，整链退出 **0**。提交前后 Git 树均为 `38b2de9d`。使用 PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。Node 与 npm 来自 `C:\nvm4w\nodejs`。日志时间为 12:21:26 至 12:36:28，约 15 分 02 秒。

- 类型、静态检查、构建和公开接口检查通过。稳定 SDK 60 个符号与快照一致，37 个已迁字段均有消费者。
- 一致性检查 75 项通过，确认 39 个预期失败。16 个变异全部检出，删除守卫测试的反向检查通过。
- 常规测试共 1,113 个文件，8,040 项通过，3 项跳过，耗时 606.55 秒。压力测试 9 个文件，24 项通过，耗时 36.08 秒。
- 语句覆盖率 99.40%，行 99.64%，函数 99.06%，分支 98.02%。

下方按阶段保留提交前各次验证的原始范围与结果。各阶段的未提交改动均已纳入 `8f2673e2`。

### 本轮工作树验证

2026-12-24 在 Windows 原工程对照 `b59b5b36` 复核未提交的工作树。使用 Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。临时目录和 npm 缓存在工程外。未修改锁文件、覆盖门槛、变异规则或风险预算。

- `npm run verify:static` 退出 0，架构与模块文档快照已同步。新依赖只经具名入口跨模块，所有模块合计 1,931 条运行时引用和 2,795 条类型引用。
- 下列 `npm test` 退出 0，24 个文件 219 项通过，Vitest 耗时 20.84 秒。`npm run build` 退出 0。插件网络和监督器隔离用例使用可控响应与模拟进程，未连接实际插件仓库。
- 首次 `npm run verify` 在文件边界检查退出 1。已将计数器、传输工厂、定价规则拆到独立文件。首次 `npm run verify:surface` 因环境键指向原文件退出 1，已将[登记位置](CONFIG_OWNERSHIP.md#适配器环境读取复核)同步到传输工厂。
- 修正后在原工程运行 `npm run verify`，09:52:41 至 10:17:44，默认并行，整链退出 **0**，耗时约 25 分 02 秒。以下为本次整链结果，不与单独计时的命令相加。

| 检查 | 原工程结果 |
| --- | --- |
| 类型、静态、构建 | 通过。风险预算未增加，覆盖豁免从 336 条降至 334 条。 |
| 一致性、变异 | 75 项检查通过，39 个预期失败得到确认。16 个变异全部检出，删除守卫测试的反向检查通过。 |
| 常规测试 | 1,112 个文件，8,026 项通过、3 项跳过，耗时 1,093.21 秒。 |
| 覆盖率 | 语句 99.40%，行 99.64%，函数 99.06%（9,005/9,090），分支 98.02%（33,037/33,702）。 |
| 压力测试 | 9 个文件共 24 项全部通过，耗时 50.14 秒。 |
| 公开面与配置 | 脚本类型、SDK 签名、视图、配置文档、37 个已迁字段的消费检查与静态例外检查通过。 |

单独计时的定向测试命令如下。

```sh
npm test -- \
  tests/coverage/wave2/plugin-media/pluginWorkerMetrics.test.ts \
  tests/coverage/wave2/plugin-media/pluginWorkerSupervisor.test.ts \
  tests/coverage/wave2/plugin-media/remotePlugin.test.ts \
  tests/coverage/wave2/plugin-media/registrySourcesShared.test.ts \
  tests/unit/pluginLoader.test.ts \
  tests/integration/pluginRuntimeInternals.test.ts \
  tests/unit/pluginRegistry.test.ts \
  tests/coverage/adapters/pluginRegistryProfile.test.ts \
  tests/unit/pluginTrust.test.ts \
  tests/coverage/wave2/plugin-media/remoteHttpSource.test.ts \
  tests/unit/config/configConsumers.test.ts \
  tests/unit/modelAdapterRegistryInjection.test.ts \
  tests/unit/routerPricingValidation.test.ts \
  tests/coverage/wave3/models/modelWrappers.coverage.test.ts \
  tests/unit/modelRouterUnconfigured.test.ts \
  tests/unit/pathSuggestion.test.ts \
  tests/unit/eventFactoryIds.test.ts \
  tests/unit/routineScheduler.test.ts \
  tests/unit/config/configSnapshotComposer.test.ts \
  tests/unit/compositionDisposeRepoMap.test.ts \
  tests/unit/networkEgressGuardInstall.test.ts \
  tests/unit/toolExposurePlanner.test.ts \
  tests/unit/perfShortCircuits.test.ts \
  tests/unit/configLayering.test.ts
```

### 2026-12-25 静态 I/O 与覆盖率豁免清理

2026-12-25 在原工程 Windows、Node 24.22.1、npm 11.19.1 下运行完整 `npm run verify`，整链退出 **0**（日志 `.tmp/verify-static-final.log`）。

- 将 `WorkerEntryUrl` 改为纯路径规则、`FileReadLimit` 与 `SafePort` 改为构造注入的实例服务，并从[静态例外清单](../defaults/impure-static-allowlist.json)移除对应 3 项；保留 13 个整类平台适配器与 33 个混合类的 47 个成员。`FileReadLimit` 原私有构造器的 1 条覆盖率豁免撤销，[豁免索引](../defaults/v8-ignore-index.json)登记 333 条，预算同步收紧为 333。
- 定向测试覆盖 `SafePort`/`SafePortProbe`、`WorkerEntryUrl`、`FileReadLimit`、LSP 与文件工具的读取上限、静态例外机检和豁免索引；`npm run verify:surface` 通过，SDK 快照仍为 60 个符号、610 条声明。
- 完整验证：类型、静态 9 项、构建、一致性（75 项，39 个预期失败）、16 个变异全部 KILLED、常规测试 1110 个文件 8025 项通过、3 项跳过（耗时 759.34 秒）、语句 99.40%（47590/47877）、分支 98.01%（33002/33669）、函数 99.07%（9010/9094）、行 99.63%（43637/43795）、压力测试 9 个文件 24 项通过（27.79 秒）、公开面与配置检查通过。6.3 仍需真实功能 PR 对照，不在本次验证范围。

### 2026-12-25 大文件拆分与上帝类基线收紧

2026-12-25 拆分五个超大服务，抽出内聚协作者并同步依赖快照，随后运行完整 `npm run verify` 退出 **0**（日志 `.tmp/verify-large-split2.log`）。

- `WorkflowRunner`（695 行）拆出 `WorkflowLedger`、`WorkflowPrompts`、`WorkflowTopology`；`Rfc3161Verifier`（686 行）把阶段检查移到 `Rfc3161Checks` 并拆出信任材料解析；`AuditPackVerifier`（682 行）拆出 `AuditPackChecks` 与 `AuditPackAnchorVerifier`；`ContextCompactor`（678 行）拆出纯边界 `CompactionBoundaries`；`AnthropicModel`（671 行）拆出协议 wire 映射 `AnthropicWireMapper`。公开符号、事件/审批/回执语义与测试判据未变；白盒用例改由新协作者调用。
- `defaults/god-class-budget.json` 基线由 maxLines 700 / maxMethods 24 / maxMethodLines 150 收紧为 670 / 24 / 148（当前最大类为 `PatchCandidatesTool` 670 行）。覆盖率豁免仍为 333 条，索引随迁移重定位；`docs/ARCHITECTURE.md` 依赖快照更新为 3250 个源码文件、运行时与含类型图均 0 环。
- 完整验证：类型、静态 9 项、构建、一致性（75 项，39 个预期失败）、16 个变异全部 KILLED、常规测试 1110 个文件 8025 项通过、3 项跳过（耗时 701.53 秒）、语句 99.40%（47603/47889）、分支 98.02%（33005/33671）、函数 99.07%（9015/9099）、行 99.64%（43649/43806）、压力测试 9 个文件 24 项通过（16.18 秒）、公开面与配置检查通过。6.3 的真实功能 PR 对照仍不在本地验证范围。

### 2026-12-25 CR 结构修复与门禁补强

2026-12-25 按整体 CR 修复可独立验证的结构问题，完整 `npm run verify` 退出 **0**（日志 `.tmp/verify-cr-fixes.log`）。

- 三个剩余模型适配器抽离协议 wire 映射：`OpenAiCompatibleModel` → `OpenAiWireMapper`、`GeminiModel` → `GeminiWireMapper`（含 `GeminiWireMapperOptions`）、`LlamaCppModel` → `LlamaCppWireMapper`；`PatchCandidatesTool` 抽出 `PatchCandidateArchive`（留档与原文判定）；`DurableJsonlAppender.mkdirIfNeeded` 改为实例方法。混合静态成员 48 → 47，`god:check` 基线收紧至 maxLines 665 / maxMethods 24 / maxMethodLines 148。
- `docs:modules:check` 并入 `verify:surface`，叶子检查 22 → 23；`defaults/convergence-budget.json` 与 README 同步。删除 `docs/CONFIG_OWNERSHIP.md` 重复的 `ResolvedConfig.crispr` 记录；`docs/ARCHITECTURE.md` 依赖快照更新为 3255 个源码文件、运行时与含类型图均 0 环。
- 完整验证：类型、静态 9 项、构建、一致性（75 项，39 个预期失败）、16 个变异全部 KILLED、常规测试 1110 个文件 8025 项通过、3 项跳过（耗时 1187.14 秒）、语句 99.40%（47607/47893）、分支 98.02%（33005/33671）、函数 99.07%（9018/9102）、行 99.64%（43653/43810）、压力测试 9 个文件 24 项通过（28.83 秒）、公开面与配置文档检查通过。6.3 的真实功能 PR 对照仍不在本地验证范围。

### 2026-12-25 自用静态 I/O helper 实例化

2026-12-25 继续收敛静态 I/O 例外，完整 `npm run verify` 退出 **0**（日志 `.tmp/verify-static-batch3.log`）。

- 将 24 个类的自用静态 I/O helper 改为实例方法（`ChromeProcess`、`AesGcmTextCodec`、`FileLongTermMemory`、`ContainerSandbox`、`DangerousCommands`、`LinuxLandlockSandbox`、`GlobTool`、`GrepTool`、`PatchedFileJournal`、`StagingWorkspace`、`GitWorkspaceSnapshot`、`GraphStore`、`ConfigFile`、`WorkspaceTrustStore`、`PluginBundler`、`PluginRegistry`、`WorkerCapabilityBroker`、`AuthorizationLedger`、`FileLock` 等），混合静态例外从 33 类 / 47 成员降到 **13 类 / 15 成员**；`impure:static:check` 通过。
- 完整验证：1110 个测试文件、8025 项通过、3 项跳过（1483.87 秒），语句 99.40%、分支 98.01%、函数 99.07%、行 99.64%，16 个变异全部 KILLED，9 个压力文件 24 项通过（20.90 秒），conformance、surface 与 `docs:modules:check` 通过。6.3 仍需真实功能 PR 对照。

### 2026-12-25 静态 I/O 混合成员续批

继续迁移自用静态 I/O 入口：`ViewMediaTool.readHead`、`PathLock.restoreClaim`/`holderOf`、`WorkspaceTrustStore.normalize` 改为实例方法；混合静态例外降至 **10 类 / 11 成员**。完整 `npm run verify` 退出 **0**（日志 `.tmp/verify-static-batch4.log`）：1110 个测试文件、8025 项通过、3 项跳过（625.26 秒），语句 99.40%、分支 98.01%、函数 99.07%、行 99.63%，16 个变异全部 KILLED，9 个压力文件 24 项通过（14.53 秒）。

### 2026-12-25 静态 I/O 成员续批（PackageRootLocator）

`PluginProfileStore.applyProfile`、`DelegationTrustRegistry.load` 改为实例方法；`BuiltinDefaults.locatePackageRoot` 保留同签名公开兼容入口，委托给构造注入文件探测器的 `PackageRootLocator` 实例。`EmbeddingStackAssembly` 通过构造注入定位器，经由 `util/api/defaults.ts` 公开具名入口引用。混合静态例外降至 **7 类 / 8 成员**，新增 `PackageRootLocator` 后 `arch:update` 的快照为 3256 个源码文件。完整 `npm run verify` 退出 **0**（日志 `.tmp/verify-static-batch5.log`）：1110 个测试文件、8025 项通过、3 项跳过（646.36 秒），语句 99.40%（47611/47897）、分支 98.02%（33007/33673）、函数 99.07%（9020/9104）、行 99.64%（43657/43814），16 个变异全部 KILLED，9 个压力文件 24 项通过（23.95 秒）；`api:check` 快照 60 符号、610 条声明。6.3 仍需连续真实功能 PR 对照。

### 1.9 内核限额契约

2026-12-24 在 `b59b5b36` 基础上的原工程工作树补测，使用 Windows、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。测试先通过顶层 SDK 取得只读配置，再通过当时包的 `/runtime` 导出解析 [8 项限额](CONFIG_OWNERSHIP.md#内核限额契约)。另测 `crispr` 默认未设置，作为启动输入会收到 `CONFIG_ERROR`。保留公开类型，未改变运行逻辑。

- 首次联跑退出 1，配置进程约 30 秒后退出，未显示断言失败。原用例单跑通过。将限额用例和只导入顶层 SDK 的用例分开，未调整超时。拆分后两次联跑均退出 0。
- 在原工程执行 `npm run build` 退出 0。随后执行下列命令退出 0，4 个文件共 23 项通过，耗时 21.09 秒。

```sh
npm test -- tests/contract/sdkPackage.test.ts tests/unit/config/configSnapshotComposer.test.ts tests/unit/runtimeLimitsFullResolution.test.ts tests/unit/runtimeLimitsHttpConnections.test.ts
```

`npm run typecheck:tests`、`npm run api:check`、`npm run config:consumer:check`、`npm run docs:config:check`、`npm run test:hygiene` 与 `npm run style:check` 均退出 0。公开快照仍为 60 个符号、613 条声明。上方完整验证早于这次补测。本次没有重跑整链，也未验收外部服务的限额执行效果。

### 1.10 适配器策略隔离

2026-12-24 在基于 `b59b5b36` 的内核工作树验证，使用 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2 和 Vitest 5.1.2。Node 和 npm 来自 `C:\nvm4w\nodejs`。改动尚未提交。

- 改动前，单跑 [4 个复现用例](../tests/unit/config/adapterPolicySnapshot.test.ts)全部失败，退出 1。改动后，同一组测试通过，并补测容器延后构造、模型超时和 SSRF。插件安装和重启、候选验证及网页抓取另有[专项测试](CONFIG_OWNERSHIP.md#适配器环境读取复核)。
- 架构检查发现启动层引用了未开放的推理入口。现由启动层和推理预算共用[原有键名](../src/contracts/ports/model/reasoningEffort.ts)。容器探测复用现有实例，删除已失效的静态例外。更新架构快照和覆盖率索引后，环境登记仍为 99 项，未索引豁免为 0。未提高预算。
- 以下命令从原工程根目录串行执行，整链退出 0。第一组 4 个文件 32 项通过，第二组 29 个文件 420 项通过。包外用例加载本次构建产物，验证无效策略通过 SDK 启动时返回 `CONFIG_ERROR`。

```powershell
npm run verify:types &&
npm run verify:static &&
npm run build &&
npm test -- tests/contract/sdkPackage.test.ts tests/unit/config/configSnapshotComposer.test.ts tests/unit/compositionDisposeRepoMap.test.ts tests/unit/config/envSnapshotInjection.test.ts &&
npm test -- adapterPolicySnapshot patchCandidatesToolContract webFetchTool.coverage egressPolicyEnv ssrfGuard browserNavigationGuard browserActTool browserScreenshotTool playwrightBrowserSession shellPolicyWrappers shellPolicyBypass shellSandboxWrapping linuxLandlockSandbox.coverage containerSandbox.coverage sandboxPolicies.coverage resumeKernel pluginWorkerSupervisor pluginRegistryProfile remotePlugin.test attestkern-900b-plugin windowsCommandContract goalCheckerParse memoryExtractor.coverage fileLongTermMemory.coverage approvalTelemetry.coverage reviewDiffTool modelCore.test tests/contract/impureStaticCheck.test.ts &&
npm run verify:surface
```

本次覆盖内核策略与参数传递。浏览器、容器和 Worker 隔离使用离线用例核对，没有启动真实浏览器或容器验证系统隔离效果。未重跑包含变异、全量覆盖率和压力测试的完整 `npm run verify`。

### 4.6 代理装配职责

2026-12-24 在基于 `b59b5b36` 的内核工作树验证，使用 Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2 和 Vitest 5.1.2。Node 和 npm 来自 `C:\nvm4w\nodejs`。尚未提交。

- [安全装配](../src/kernel/security/install/agentPolicyInstaller.ts)复用工作区路径解析器。解析后的策略路径写入只读副本，子代从执行端口继承父级台账。[委派测试](../tests/unit/config/configConsumers.test.ts)在启动后删除临时策略文件，再委派子代理列出目录。按测试配置，父级随后拒绝写文件，另一宿主仍可通过同一判定。
- [父子配置](../src/kernel/composition/configSnapshotComposer.ts)共用 13 个字段的白名单，保留显式关闭和零预算。记忆作用域在构造快照时去除首尾空白，[子代存储](../src/kernel/adapters/storage/install/sessionStorageInstaller.ts)按子工作区选取附件目录。内置工具清单与安装顺序未改。
- 迁移前后单跑 `npm test -- tests/unit/config/configConsumers.test.ts tests/unit/subagentIsolationWiring.test.ts tests/unit/configPathAndLoad.test.ts tests/unit/capflowDelegation.test.ts` 均通过 23 项，退出 0。首次架构检查指出记忆模块入口不匹配，改用装配入口。默认入口可达性检查发现授权接口失去调用方，策略装配已复用授权接口。语义召回文档补齐配置读取位置。未增加豁免或提高预算。

本次定向验证在原工程根目录串行执行，整链退出 0。第一组 18 个文件通过 151 项，包外 SDK 通过 8 项。另跑 `npm run docs:modules:check` 退出 0，核对 11 个模块。

```powershell
npm run verify:types &&
npm run verify:static &&
npm run build &&
npm test -- tests/unit/config/configConsumers.test.ts tests/unit/subagentIsolationWiring.test.ts tests/unit/configPathAndLoad.test.ts tests/unit/capflowDelegation.test.ts capflowWiring capflowDualChannel authZenFloorPolicy ssrfWiring memoryScope configSnapshotComposer envSnapshotInjection compositionDisposeRepoMap subagent.coverage semanticRecallConfig embeddingStackAssembly.coverage attestkern-200d-config providerPresetsBudgetConfig toolPackageExtension &&
npm test -- tests/contract/sdkPackage.test.ts &&
npm run verify:surface
```

[扩展演练](API_CONSUMERS.md#合并复测)的 5 项另行筛选复跑通过，退出 0，已包含在上述测试中。6.3 仍需连续真实功能 PR 的对照证据。旧键别名和未消费 CRISPR 兼容类型已按用户要求删除，未迁移的文件校验规则保持不变。以上为当时定向验证记录；随后入口清理与配置清理分别完成过完整 `npm run verify`。

### 5.5 旧入口迁移复核

2026-12-24 在基于 `b59b5b36` 的内核工作树验证。Windows、PowerShell 7.7.0、Node 24.22.1、npm 11.19.1、TypeScript 7.0.2、Vitest 5.1.2。Node 和 npm 位于 `C:\nvm4w\nodejs`。本批尚未提交。

- 历史包外迁移用例（`legacyEntries.mts` 已随旧入口删除）当时用固定文本模型运行同一个未绑定步骤。当时修复前旧 `/runtime` 成功，`/embed` 在调用 `childRuntime.build` 时失败；共用[组合层构造器](../src/kernel/composition/workflowRunner.ts)后两个入口都返回 `reply`。当前保留入口以[宿主绑定测试](../tests/unit/workflowHostBinding.test.ts)为准。[宿主对账示例](../examples/host-integration/workflow-business-receipts.mjs)继续覆盖自定义绑定。
- 严格类型检查区分配置和执行端口。两份宿主代码把 `authZenEvaluator` 传给 `authZenPolicy`，未启用原生执行器。迁移用例核对 16 个同名值、12 组类型双向赋值和旧 `StepRunner` 单参数签名。原有[单步行为测试](../tests/unit/stepFinalizeTools.test.ts)继续通过。
- 首次架构检查提示快照过期。`npm run arch:update` 退出 0，入口的一条值依赖从自治模块转到组合层，内核增加一行内部重载说明。未调整依赖许可、风险预算或 SDK 签名快照。
- 在原工程根目录执行 `npm pack --pack-destination $env:TEMP`，将压缩包写入工程外临时目录，退出 0。包含原生 `prepack` 的构建和导出检查，当时 17 个显式目标及 24 个默认资源齐全（该历史计数已被后续删除取代，最终为 14 条 exports）。另将该压缩包解到独立宿主的 `node_modules/@attestkern/kernel`，链接本机已安装的依赖。对复制的迁移用例执行 `tsc --noEmit --strict --exactOptionalPropertyTypes --module NodeNext --target ES2023 --types node legacyEntries.mts` 和 `node legacyEntries.mts`，整链退出 0。

原工程定向验证整链退出 0，11 个文件的 108 项测试全部通过，稳定 SDK 的 60 个符号与快照一致。

```powershell
npm run verify:types && npm run verify:static && npm run verify:surface && npm run docs:modules:check && `
  npm test -- tests/contract/sdkPackage.test.ts tests/contract/hostIntegrationExamples.test.ts `
    tests/integration/sessionIntegrity.test.ts tests/integration/acpStdioKernel.test.ts `
    tests/unit/stepFinalizeTools.test.ts `
    tests/unit/workflowBindings.test.ts tests/unit/workflowHostBinding.test.ts `
    tests/contract/mcpTaskLoop.test.ts tests/contract/a2aProtocolContract.test.ts `
    tests/contract/delegationWiring.test.ts
```

当时未重跑完整 `npm run verify`、未发布包、未核验外部项目。该历史验证之后，用户明确要求不再预留，四个旧入口及其兼容导出已全部删除；[已退役入口](API_CONSUMERS.md#已退役入口)是最终状态，5.5 不再跟踪兼容期。

### 阶段 5 内部薄转发退役与 ENV 归位

2026-12-24 在 Windows 原工程按依赖顺序完成两批清理，未删改任何公开导出、`package.json` 导出子路径或稳定 SDK 签名。

- 提交 `3c44da0a`（上一提交 `971055e9`）：删除 23 个只做转发的内部文件与 1 个带环境解析的兼容壳，共 24 个文件。所有仓内消费者直接指向真源：`src/foundation/`、`src/contracts/`。`ToolIntentPolicy` 的 env 模式解析由契约表 `ENV.intentPolicy` 与启动层 `ConfigSnapshotComposer` 负责，测试不再改真实进程环境。`src/runtimePublic.ts`、`src/receipts.ts` 等公开入口的导出名保持不变，仅更新内部来源。`docs/WIRING.md` 的旧零入边行、`defaults/offpath-policy.json` 的 4 条旧路径已移除；`docs/SECURITY.md` 的实现路径更新为 `src/kernel/util/toolIntentPolicy.ts` 与启动解析器。覆盖率探针改为从真源加载，未增加豁免。
- 提交 `0288c9df`：`ENV`、`EnvName` 的读取方共 35 个文件改从 `src/contracts/ports/config/envName.ts` 导入，移除 `src/kernel/config/kernelEnv.ts` 的兼容 re-export，仅保留唯一环境读取类；同时删除 `contextPolicyConfigValidator.ts`、`repoMapInjector.ts`、`retrievalContextSupply.ts` 三个实现类上的过渡类型 re-export，3 个测试改从 `src/contracts/ports/context/...` 直接导入。行为与配置优先级未变。
- 测试侧：`maintenanceRunner.test.ts` 的 schedule 用例不再在 fake interval 中同步触发整个维护巡检，只记录周期并补测无配置段时取 env 间隔；避免并行负载下巡检 I/O 放大造成的 30 秒超时。未调整任何超时或覆盖率门槛。
- `npm run arch:update` 同步了 `docs/ARCHITECTURE.md` 依赖快照（3,248 个源码文件、运行时与含类型图均 0 环、跨层违规 0）；`defaults/v8-ignore-index.json` 仅重定位 2 行因注释/import 变动漂移的豁免位置，条数不变（334）。
- 2026-12-24 18:42–18:55 在本树运行完整 `npm run verify`，整链退出 **0**（默认并行，日志 `.tmp/verify-post-facades.log`）。类型与静态（boundary/arch/style/god/maturity/wiring/offpath/test:hygiene/drift 20 项均过）、build、一致性 75 项确认 39 个预期失败、16 个变异全部 KILLED 且删守卫反向检查通过；常规测试 1,113 个文件、8,039 项通过、3 项跳过（耗时 561.14 秒）；语句 99.40%、分支 98.02%、函数 99.06%、行 99.64%；压力测试 9 个文件 24 项通过（20.64 秒）；`verify:surface` 通过，稳定 SDK 60 个符号、613 条声明与快照一致。测试总数较上一基线少 1 项，是退役 facade 的重复探针与 identity 断言随文件删除，未删其他行为用例；后续已补回被误删的 `foundation/concurrency/pendingRequests/pendingEntry.ts` 探针（util harness 由 172→165），该单文件定向重跑 3 个入口 harness 退出 0，未改变行为覆盖要求。
- 合并后状态（2026-12-25）：上游已于 2026-12-24 发布 `alpha.66`，`v0.1.0-alpha.66` 标签指向 `1da48bdb`，registry 回读 `alpha` → `0.1.0-alpha.66`、`latest` → `0.1.0-alpha.63`。本地 `git pull` 以合并提交 `9fd7fa1b` 纳入上游发布提交，原生二进制采用已发布标签中的版本，保留本轮内部清理。官方发布说明已声明部分旧入口自 `alpha.66` 进入弃用期，仍须保留完整 minor；该合并时的全部公开子路径和旧导入尚未移除（其后于 2026-12-25 由入口清理提交取代，5.5 已完成）。6.3 的 PR 复核 2026-12-24 再次查询 GitHub，仍为 20 个 PR（#1 早于架构改造、其余 19 个为依赖或 CI 更新），真实功能样本仍为 0。

### 运行时核心与基础层解耦

相对 `1272cadc`，核心到 `kernel-util` 的 107 条引用（95 条运行时、12 条类型）与基础层到 `contracts` 的 19 条类型引用均降至 0。原有跨模块内部路径与模块环保持为 0。

- [Agent 装配入口](../src/kernel/composition/agent.ts)按实例传入日志、编号、检查点、记忆注入和长任务服务。上下文模块负责压缩与投影，安全模块在结果落账前处理打码、隔离与外溢，存储模块维护检查点与副作用日志。
- 基础层保留纯算法与最小输入类型。沙箱拒绝归安全模块，技能筛选归上下文模块，工具结果预算归回合。JSON-RPC 的消息构造与守卫随协议契约维护。
- 该历史节点曾保留包导出和 `/runtime` 的原构造入口；随后旧入口已删除，内部直接引用按所属模块迁移。核心提示与插话词表通过包内 JSON 资源载入，缺失资源会阻止模块加载。
- `npm run arch:check` 与 `npm run arch:update` 都拒绝这两类依赖。[负例](../tests/unit/moduleDependencyMatrix.test.ts)预填旧存量后再次检查，防止通过更新快照放行。

### 跨模块内部路径迁移

相对 `87fb40a7`，379 个文件的 871 条内部路径引用（842 条运行时、29 条类型）降至 0。8 个共用的纯计算类迁入基础层，其中数组访问的 4 条核心引用不再经过旧工具层。该阶段保留的 19 条基础层类型引用已在后续解耦中移除。存量表只删除已迁移的文件边。

包导出路径保持原样。仓内调用方经[模块入口清单](../scripts/lib/moduleInterfaces.ts)列明的具名入口、基础层或契约访问其他模块。预算状态工具只需要快照，适配器环境入口不提供切换快照的操作。运行时如何传递环境值仍由配置迁移任务负责。

拆分可选入口时分别核对 17 个 JavaScript 包入口的静态依赖。主入口静态可达文件从 886 个增至 974 个，新增的具名转发文件会参与加载，17 个入口均未提前加载原先不依赖的实现。默认路径外的独立入口及兼容文件见[逐文件登记](../defaults/offpath-policy.json)。

在 Windows 原工程使用 Node 24.22.1、npm 11.19.1、TypeScript 7.0.2 执行 `npm run verify`，整链退出 **0**。常规测试 8,010 项通过、3 项跳过，压力测试 24 项通过。协议一致性、16 个变异和公开接口检查均通过。336 条覆盖率豁免的目标、理由和证据不变。

**冷导入对照。** 旧版隔离副本的 `npm run build` 因 TypeScript 7 写入副本目录被拒绝（TS5033）退出 2。沿用[性能基线](PERFORMANCE_BASELINE.md#样本与判读)的对照方法，两份副本均使用已安装的 `node node_modules/typescript-legacy/bin/tsc -p tsconfig.json`，版本 5.9.3，均退出 0。复制运行资产后，交替先后顺序，每版用 8 个独立 Node 进程计时导入 `dist/index.js`。中位数从 2,669 毫秒升至 2,719 毫秒，配对变化中位数 +4.4%，旧版样本观察容差 ±6.4%。样本有限，不能据此排除冷启动回退。

### 6.3 拆环复核

| 原来的回路 | 现在的依赖方向 |
| --- | --- |
| 工具与扩展自治、子代理与装配 | [工作流工具](../src/kernel/autonomy/tools/workflow)归扩展自治。[主装配](../src/kernel/composition/tools/agentTools.ts)和 当时 `/runtime` 的工作流入口（现仅内部测试使用 [workflowRunner](../src/kernel/composition/workflowRunner.ts)）注入子代工厂。扩展只使用[子代执行端口](../src/contracts/ports/subagent/subagentExecutionPorts.ts)，不再导入启动清单。 |
| 审计、策略、存储、评测 | 缓存、存储与策略直接使用基础层 JCS，事件证明和污点承诺共用 [Merkle 树](../src/foundation/merkleTree.ts)。[治理入口](../src/kernel/governance/wasmPolicyEvaluator.ts)绑定签名验证，策略适配器保留检查顺序。晋升账本、遥测链、审计字段守卫归审计模块。 |
| 工作台与完整宿主 | [工作台宿主](../src/kernel/composition/workbenchHostFactory.ts)提供所需的鉴权、日志、环境和端口服务。完整宿主复用这些服务，工作台无需创建完整宿主。 |
| 运行时、配置与共享工具 | 共享令牌与错误类型进入契约层。环境入口和共享 schema [分别计入矩阵](adr/ADR-001-module-map-and-core-isolation.md#阶段-63-的依赖方向)，两者只可依赖自身、契约和纯算法。 |
| 文件内的反向类型引用 | 类型直接引用定义处，常量与其派生类型放在一起。协调器池和污点累加器按需要的行为约束类型。哨兵只读取诊断字段。 |

第一次复核时，8 个能力模块互相可达，包含支撑代码时为 12 个。先拆除上下文与评测的回路，再拆除剩下的 7 个能力模块之间的回路。文件级补查另发现 32 组包含类型引用的循环。现在[架构快照](ARCHITECTURE.md#依赖图快照机检)中的文件图、完整模块图和能力模块子图，单看运行时或加入类型后均无环。

相对于 `690674de`，成环模块边从 120 条减到 0，内部路径引用从 939 条减到 871。24 条保留的旧引用随调用方或定义文件迁移，逐条对应原记录，未把旧路径留作第二份许可。两个包外装配入口已在[可选路径登记](../defaults/offpath-policy.json)列明用途。原有 336 处覆盖率豁免只同步位置，未增加豁免或提高风险上限。

**拆环后的整体验收。** 2026-12-23 在 Windows 原工程使用 Node 24.22.1、npm 11.19.1 运行 `npm run verify`。首次在配置文档检查退出 1，原因是限额定义迁移后生成器漏读了 7 个字段。[文档生成与消费检查](../scripts/lib/configSliceSources.ts)现共用目录清单，[配置表](API.md)保留原有 30 个切片字段。[回归测试](../tests/contract/configDocTable.test.ts)覆盖只有共享定义目录及两个目录同时存在的情况。

重新执行完整 `npm run verify` 退出 **0**。常规测试 8,007 项通过、3 项跳过，压力测试 24 项全部通过。复核 3,140 个源码文件和 9,936 条依赖，未解析引用、自引用、文件环及模块环均为 0。

**上下文与评测的首轮复核。** [命中率统计](../src/kernel/context/repoMap/cacheHitRateCollector.ts)由唯一的生产使用方[仓库地图引擎](../src/kernel/context/repoMap/repoMapContextEngine.ts)持有。上下文到评测的运行时和类型引用各从 1 降到 0。反向保留 3 条运行时引用，包括[长记忆评测](../src/kernel/eval/longMemEval.ts)的检索供给和[评测入口](../src/eval.ts)的检索融合、消融评测导出。此步将涉及循环的能力模块从 8 个减到 7 个。

在 Windows 原工程使用 Node 24.22.1、npm 11.19.1。改动前先经 `cacheStats()` 验证空快照、命中率、不同引擎隔离与清理缓存后的累计读数。改动后以下整链退出 **0**，7 个文件的 60 项测试通过。

```sh
npm run arch:update && npm run arch:check && npm run boundary:check && npm run style:check && npm run verify:types && npm run typecheck:scripts && npm run api:check && npm test -- tests/coverage/wave4/media-context/repoMapContextEngine.coverage.test.ts tests/coverage/config/observabilityExporters.test.ts tests/unit/repoMapEnginePool.test.ts tests/unit/compositionDisposeRepoMap.test.ts tests/unit/longMemEvalInjection.test.ts tests/unit/moduleDependencyMatrix.test.ts tests/unit/capabilityPorts.test.ts
```

**扩展演练复验**。在 `690674de` 上使用 Node 24.22.1、npm 11.19.1，以下整链退出 **0**。定向测试另有 5 项未匹配名称。完整 `npm run verify` 的执行时点和结果见 [6.2](#阶段-62-原工程验收)。

```sh
npm run arch:check && npm run docs:modules:check && npm run verify:surface && npm test -- tests/integration/toolPackageExtension.test.ts tests/contract/sdkPackage.test.ts -t "扩展工具包|注册重名模型|包外问答协议"
```

## 结构约束

- 工具调用经 `StepToolExecutor`，非工具副作用经 `EffectExecutor`。审批、沙箱、取消和审计不能被绕开。
- `SessionStateStore` 保存跨回合状态，`TurnPolicy` 管理单个回合的步数、预算与限制。生命周期见[架构](ARCHITECTURE.md)。
- 配置按字段确定唯一校验方，已迁入切片的字段由切片负责。配置表由源码生成，`npm run config:consumer:check` 校验消费者。
- 行为变更需要契约和失败场景验证。按[模块手册](modules/README.md)查找对应测试。

### 2026-12-26 公开入口签名门禁（CR-9）

- `api:check` 从只核对顶层 `src/index.ts` 扩展为按 `package.json#exports` 的 13 个显式源码入口（顶层 + 12 个具名子路径/错误兼容入口）逐个收集导出与可达声明，快照写入 `scripts/api-golden.json`（13 入口、594 个导出符号、2450 条声明，约 920 KB）。`publicSurface` 复用一次 TypeScript 程序并通过共享收集器逐入口提取；同名声明保留两份签名（`WorkflowRunner` 在 `/embed` 与其基类同名，`EvidenceVerdict` 在 `/receipts` 与 RFC3161 撤销检查局部类型同名），后出现者键为 `Name#2`。顶层 `src/index.ts` 的 60 符号、610 声明与变更前逐字一致。
- 入口集合与快照不一致（缺入口/多入口）、任一入口导出增删改名或声明变化、缺失或形状错误快照都会使 `api:check` 失败；快照不会自动改写，需显式 `--update-golden` 并记录迁移说明。`publicSignatures` 新增多入口回归测试（新增子路径导出、移除入口、克隆跨入口收集不污染），测试 7 项全部通过；定向门禁 `publicSignatures`/`apiSurfaceGate`/`gateMutation`/`publicApi`/`unifiedPublicSurface` 26 项通过。
- 顶层 SDK 仍是唯一稳定兼容承诺面；12 个具名子路径有快照门禁但只提供能力、不单独承诺稳定兼容。`docs/API.md`、`docs/BOUNDARY.md`、ADR-004、README、模块手册、CHANGELOG 与 `scripts/moduleDocs.ts` 生成统计同步更新。
- 完整 `npm run verify` 退出 **0**（日志 `.tmp/verify-cr9.log`）：1110 个测试文件、8027 项通过、3 项跳过（689.14 秒），语句 99.40%（47627/47913）、分支 98.02%（33021/33687）、函数 99.07%（9028/9112）、行 99.64%（43674/43831），16 个变异全部 KILLED，9 个压力文件 24 项通过（17.69 秒）；`api:check` 快照一致（13 入口、594 符号、2450 声明）。

### 2026-12-25 迁尽混合静态 I/O 例外

本批在 `c50da4d6` 基础上迁尽剩余 7 个混合类 / 8 个静态成员：`PathSuggestion` 改为实例（可注入时钟/目录读取/cache 实例化）；`PathBinaryResolver.forEnvironment` 委托 `BinaryPathEnvironment.optionsFor`；`StagingWorkspace.create` 委托 `StagingWorkspaceProvisioner.provision`；`WorkflowIsolation.create` 迁出为 `WorkflowIsolationCreator.create`（`WorkflowIsolatedRun` 改调实例，git 子进程留在实例 `WorkflowIsolation.initializeGit`）；`WorkflowWriteSnapshot.capture` 委托 `WorkflowWriteSnapshotCapturer.capture`（工作流实例经协作者取 `CapturedWorkflowWrite` 后建句柄）；`EffectJournal.open` 委托 `new EffectJournal(path).load()`，重放解析、告警与去重语义留在实例；`LongTaskSandbox.materialize` 委托实例 `LongTaskSandbox.build`（`initGit` 为实例方法，Runner/SelfCheck 构造注入 `build`）。`ioMembers` 7 类/8 成员 → **0 类/0 成员**；新增 5 个源码文件（`BinaryPathEnvironment`、`StagingWorkspaceProvisioner`、`WorkflowIsolationCreator`、`WorkflowWriteSnapshotCapturer`、`CapturedWorkflowWrite`）后 `arch:update` 为 3261 个源码文件。

验证：完整 `npm run verify` 退出 **0**（日志 `.tmp/verify-static-batch6.log`）：1110 个测试文件、8025 项通过、3 项跳过（747.96 秒），语句 99.40%（47627/47913）、分支 98.02%（33021/33687）、函数 99.07%（9028/9112）、行 99.64%（43674/43831），16 个变异全部 KILLED，9 个压力文件 24 项通过（15.35 秒）；`api:check` 快照 60 符号、610 条声明。`impure:static:check` 13 个 I/O 静态类候选 / **0 个静态成员** / 0 个可变静态字段；`boundary:check` 19 处副作用出口全部在白名单；`arch:check` 3261 文件、运行时环 0、含类型文件环 0、跨层违规 0、模块新增违规 0；`drift:check` 20 项指标全部在预算内（`reach.indexUnreachableLines` 31969 = 预算、`tests.v8Ignores` 333、`tests.v8IgnoreUnindexed` 0）。

## 风险指标

| 范围 | 指标 | 核对内容 |
| --- | --- | --- |
| 公开面 | `pkg.subpaths` | `package.json#exports` 的键。符号签名另由 `npm run api:check` 校验 |
| 配置 | `config.envNames`、`config.envSites`、`config.bareReads`、`config.fields` | 环境变量名、读取位置、绕过分区的访问和字段范围 |
| 回合 | `core.turnWiringFields`、`core.turnLedgerWriters` | 回合装配字段和账本外的用量累加 |
| 错误 | `errors.bareThrows`、`errors.unknownSites` | 裸抛和未分类错误 |
| 测试 | `tests.sourceText`、`tests.v8Ignores`、`tests.v8IgnoreUnindexed` | 源码文本测试、覆盖率豁免及无效索引。每条指令按 [ADR-008](adr/ADR-008-coverage-evidence.md) 复核 |
| 验证 | `verify.gates`、`verify.checks` | 验证阶段和实际执行的检查 |
| 可达性 | `reach.indexUnreachableLines` | 从顶层入口不可达的代码，另见[接线说明](WIRING.md) |

## 验收

在仓库根目录执行。先定位具体超限项并修复，再检查预算差异。不得通过增加豁免、提高上限或降低覆盖率门槛使验证通过。

```sh
npm run drift:check
npm run docs:modules:check
npm run verify
npm run bench:behavior
```

`bench:behavior` 单独核对固定场景和参考解。真实模型评测使用 `npm run eval:longtasks`，需要凭据且可能产生费用，未包含在 `verify` 中。
