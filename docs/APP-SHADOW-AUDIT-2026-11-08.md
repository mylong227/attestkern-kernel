# 应用侧影子审计与核心解耦记录（2026-11-08）

> 口径：应用仓 = `D:\deepseek\omniharness-app`（只读审计；本仓不代改应用代码）。
> 目标：找出应用侧**仍可收编进核心**的通用件、核心侧**重复/耦合/不合理装配**，并给出
> 「已做 / 可删 / 保留 / 下一步」四类裁决。行数按本仓 `src/**/*.ts` 的 `split('\n')` 口径。

## 1. 应用侧影子：可直接退役的 7 件

| 应用侧文件 | 行数 | 内核对应 | 裁决 |
| ---------- | ---- | -------- | ---- |
| `src/host/extensions/kernel/adapters/vault/envVault.ts` | 104 | `kernel/adapters/vault/envVault.ts`（逐字节同源） | **删除应用影子**，经内核深路径 `kernel/adapters/vault/envVault.js` 消费；应用 `kernel:surface` 重新生成 |
| `src/host/extensions/kernel/adapters/vault/cryptoVault.ts` | 241 | `kernel/adapters/vault/cryptoVault.ts`（内核版更强） | **删除应用影子**。应用版是旧实现：单轮 SHA-256 派生、无单飞、无旧密钥回退、无临时密钥告警；内核版已 scrypt + 旧格式回退 + 单飞 + 告警 |
| `src/host/extensions/kernel/adapters/isolation/isolationLadderFactory.ts` | 46 | **本次新增** `kernel/adapters/isolation/isolationLadderFactory.ts` | **删除应用影子**，改从 `@omniharness/kernel/sandbox` 取 `IsolationLadderFactory` |
| `src/host/extensions/kernel/adapters/mcp/sdkPreferredMcpConnector.ts` | 72 | **本次新增** `kernel/adapters/mcp/sdkPreferredMcpConnector.ts` | **删除应用影子**，改从 `@omniharness/kernel/mcp` 取 `SdkPreferredMcpConnector` |
| `src/host/extensions/kernel/util/sessionStorageLocation.ts` | 55 | **本次新增** `kernel/maintenance/sessionStorageLocation.ts` | **删除应用影子**，改从 `@omniharness/kernel/maintenance` 取 `SessionStorageLocation` |
| `src/host/extensions/kernel/util/sessionGc.ts` | 318 | **本次新增** `kernel/maintenance/sessionGc.ts` | **删除应用影子**；应用 `MaintenanceRunner` 改调内核 `SessionGc` |
| `src/host/extensions/kernel/util/tmpSweep.ts` | 178 | **本次新增** `kernel/maintenance/tmpSweep.ts` | **删除应用影子**；应用 `MaintenanceRunner` 改调内核 `TmpSweep` |

迁移顺序（应用仓）：

1. `package.json` 升到含本次改动的内核 tgz（`npm run kernel:vendor`）；
2. 业务 import 改指 `src/host/kernel/` 分域对接面，跑 `npm run kernel:surface`；
3. 删除上表 7 个文件，跑 `npm run kernel:check`（第 8 条会拒绝生成物漂移）；
4. `npm run verify`。

## 2. 应用侧保留（不迁核心）

| 文件 | 保留理由 |
| ---- | -------- |
| `util/maintenanceRunner.ts`（367 行） | 编排 **serve 实例记录**（`ServeInstance`）与应用启动时机；只应改调内核 `SessionGc` / `TmpSweep`，编排本身属宿主生命周期 |
| `util/serveInstance.ts`（218 行） | 宿主进程 pid 记录与判活，依赖应用启动方式 |
| `worker/cliWorker.ts` / `externalCliWorker.ts` / `windowsShim.ts` | 应用 CLI 子进程协议，不是内核能力 |
| `adapters/laya/**` | 厂商本地决策引擎（项目专用） |
| `adapters/live/webLiveView.ts` | Web 传输投影，UI 壳职责 |
| `adapters/schedule/cronerSchedule.ts` | 宿主定时器；内核已有 `autonomy` DAG，不混用调度语义 |

## 3. 应用侧通用件（M31 已迁入内核）

| 应用侧文件 | 行数 | 内核落点 | 状态 |
| ---------- | ---- | -------- | ---- |
| `adapters/model/modelCapabilityProbe.ts` | 383 | `kernel/adapters/model/modelCapabilityProbe.ts` | ✅ 已迁入，经 `./eval` 导出 |
| `security/injectionSnapshotAggregator.ts` | 249 | `kernel/eval/injectionSnapshotAggregator.ts` | ✅ 已迁入，经 `./eval` 导出 |
| `security/injectionMetric.ts` | 70 | `kernel/eval/injectionMetric.ts` | ✅ 随聚合器一并迁入（编排层不能悬空） |

为容纳这 702 行，`m4-source-lines` 上限由 138,000 明确放宽到 **139,000**（planCheck 判据标题已写
「+1K=M31 应用侧模型能力探针与注入度量收编（632 行；交换条件：应用侧退役两份影子）」）。
应用侧升级内核 tgz 后即可删除上表三个文件、把 import 改指 `@omniharness/kernel/eval`。

## 4. 核心侧本次已处理

| 问题 | 处理 |
| ---- | ---- |
| `ToolGate` 8 个位置参数（含 2 个布尔位） | `ToolGateOptions` 命名装配；6 处调用点同步 |
| `TurnRunner` 14 个位置参数 | `TurnRunnerOptions` 命名装配；3 处调用点同步 |
| `StepToolExecutor` 941 行、职责过多 | 抽出 `ToolCallStager`（批级事件按模型序提交）、`ToolResultPipeline`（打码/外溢/注入隔离/沙箱标注/附件外置/监督上报）与 `ToolExecutionGuard`（只读重试/看门狗/取消竞速）；执行器降到 592 行，只留门禁/钩子/执行编排 |
| `AppendOnlyEventLog` 与 `SessionRecorder` 两套事件构造 | 删除 `AppendOnlyEventLog.appendUser/appendAssistant/appendReasoning/appendToolCall/appendToolResult`（生产零消费） |
| `SessionRecorder` 两份倒扫 | 合并为 `lastTextOf(type)` |
| `LoopGuard` 两份 FNV-1a | 合并为 `LoopGuard.fnv1a` |
| `Agent` / `turnCompletionGateFactory` 三处 `as unknown as { lastFailure }` | `ToolPort` 增加可选 `lastFailure` 读取面，三处结构断言删除 |
| 孤儿 JSDoc / 同行 `const` / 类尾空注释 | `agent.ts` / `sessionRecorder.ts` / `loopGuard.ts` / `runtime.ts` / `eventPersister.ts` 清理 |
| 维护域只存在于应用 | 新增 `kernel/maintenance` + `./maintenance` 子路径（会话保留 / 临时清扫 / 会话目录单一事实源） |
| `createOmniKernel` 1533 行 | 拆为 `omniKernel.ts`（466）/ `omniKernelAssembler.ts`（339）/ `omniKernelReceipts.ts`（256）/ `omniKernelEventPorts.ts`（218）/ `omniKernelTypes.ts`（302）/ `omniKernelSupport.ts`（70）；`createOmniKernel.ts` 退化为 33 行稳定 barrel |
| `Agent` 会话资源生命周期混在主循环 | 抽出 `AgentSessionRuntime`（登记 / 取消 / write-behind / 回卷 / 收尾，240 行）；`Agent` 降到 585 行 |
| `TurnRunner` 同时管步进与完成判定 | 抽出 `TurnCompletionJudge`（证据下限 / 闸门 / reviewer / 待办，296 行）；`TurnRunner` 降到 606 行 |
| `StepContextBuilder` 同时管 repo-map / 前缀测量 / 压缩 | 抽出 `RepoMapInjector`（135 行）与 `ContextPrefixMeter`（119 行）；`StepContextBuilder` 降到 386 行 |
| 核心热路径的 `OMNI_*` 直接读取 | 收敛到 `RuntimeFlags`（键名 / 默认值 / 关闭语义单一解析）；Agent / 上下文 / 工具执行 / 失控检测 / 预算 / 复杂度 / 会话注入全部改读语义化属性 |
| `ToolResultPipeline` 无直判 | 新增 `tests/unit/toolResultPipeline.test.ts` 3 例：打码先于外溢 / 注入隔离保留附件 / 策略拒绝与命令非零退出不计健康失败 |
| 核心固定文案散落在 7 个类里 | 新增 `defaults/harness-texts.json` + `HarnessTexts`：系统提示 / 平台方言 / 失控纠偏 / 完成闸门 / 待办纠偏 / 规划要求 / 续跑引导 / 收尾检查清单 / 回合失败留痕全部外置；`Shape` 声明式校验 fail-closed，模板占位符由 `tests/unit/harnessTexts.test.ts` 拦截 |
| 52 个工具描述 + 134 条参数说明硬编码在定义里 | 新增 `defaults/tool-texts.json` + `defaults/tool-param-texts.json` + `ToolTexts`：描述与 `TOOL_NAMES` 一一对应，参数按 `tool.path` 扁平键索引，`tests/unit/toolTexts.test.ts` 逐值对账；缺条目构造即 fail-closed |
| 状态值散落为字符串字面量 | 9 组状态改为 `as const` 值表 + 类型推导；`MODE_ORDER` 复用 `SAFE_MODES`；`tests/unit/statusEnums.test.ts` 钉住完整/去重 |

## 4.1 文案分层裁决（2026-11-08）

| 层 | 落点 | 规则 |
| -- | ---- | ---- |
| 模型/用户可见固定文案 | `defaults/harness-texts.json` | 系统提示 / 纠偏 / 闸门 / 规划 / 续跑 / 清单 / 失败留痕；改文案改数据 |
| 工具级描述 | `defaults/tool-texts.json` | 52 个 `TOOL_NAMES` 一一对应；缺条目构造 fail-closed |
| 工具参数说明 | `defaults/tool-param-texts.json` | `tool.path` 扁平键；带默认值/上限的模板用 `{default}`/`{max}` 占位，由代码传值 |
| 工具执行期固定文案 | `defaults/tool-result-texts.json` | `tool.key` 扁平键：交互提示 / 成功回执；缺条目取值 fail-closed |
| 人读报告固定文案 | `defaults/report-texts.json` | 沙箱能力表 / 工作区信任清单 / 模型能力卡；改报告文案改数据 |
| 词表数据 | `defaults/tool-exposure.json` | 类别提示语 / 关键词 / 工具名 / 判定理由；工具名必须已登记 |
| 通用/诊断文案 | `defaults/kernel-texts.json` | 工具结果、协议报错、校验诊断等按 `模块.上下文.类别.序号` 扁平键外置；缺键 fail-closed |
| 工具名 | `TOOL_NAMES` | 唯一枚举；不允许第二份字面量 |
| 状态值 | 28 组 `as const` 值表（`TODO_STATUSES` / `SAFE_MODES` / `VERIFICATION_STATES` / `TOOL_ERROR_CODES` / `GRAPH_NODE_STATUSES` / `ISOLATION_LEVEL_ORDER` / `TRUST_TIER_ORDER` / `CONTENT_TRUST_TIERS` / `PLAN_STATUSES` / `APPROVAL_DECISIONS` / `RULE_DECISIONS` / `SANDBOX_*` / `REASONING_EFFORTS` 等） | 值表是唯一来源，类型由值表推导；不写成自由字符串 |
| 错误码 | `ErrorCode` / `ToolErrorCode` | 机读码是稳定契约；承载它的文案已收进 `kernel-texts.json`（配置加载器自举报错除外，见下） |
| 日志 | 结构化事件键（如 `turn.end`） | 键是查询契约；不拼用户文案 |

> **两处保留在代码里的例外**（由 `tests/unit/kernelTexts.test.ts` 显式放行）：
> 1. **配置加载器自举报错**（`builtinDefaults` / `TextCatalog` / `KernelTexts` / 各文案目录类）：
>    配置文件缺失/损坏时，报错本身不能再依赖配置文件，否则会静默变成空错误；
> 2. **浏览器 bundle 的 `projectSession.ts`**：`workbench-view` 的运行时图必须零 `node:` 依赖，
>    不能 `import` 走 `node:fs` 的目录；这 5 条 UI 标签需要宿主注入（下一批 API 变更）。

## 5. 剩余观察（不再是阻塞项）

- 仍有 4 处「可注入 `env` 的默认参数」（`LongHorizonCoordinator` / `NativeTokenAccounting` /
  `ToolResourceGate` / `ToolExposurePlanner`）：这是刻意保留的**测试注入面**，不是重复读取；
  生产路径的默认值也已由各调用方显式传入或由 `RuntimeFlags` 解析。
