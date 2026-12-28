# 工具执行（tools）

## 责任

把模型的工具请求分派给宿主实现，向会话记录执行结果。

## 不变量

审批、沙箱、授权、串行屏障和计划模式各自生效。未放行时不得执行工具。超时中止工具，并按调用标识返回一次失败结果。

## 入口

通过顶层 `ToolPort` 注入，内置工具从 `@attestkern/kernel/tools` 选取。执行保护见 `src/kernel/core/loop/toolExecutionGuard.ts`。

仓内装配入口 [ToolContribution.bind](../../src/kernel/adapters/tool/toolContribution.ts) 在策略安全模块之后绑定宿主工具。必须能列举和执行工具，声明的直接列表、卸载和失败查询方法必须可调用。执行时仍由统一工具链做授权和结果配对。

写入、编辑和应用补丁共用[三方合并器](../../src/kernel/adapters/tool/fs/merge/textThreeWayMerge.ts)。行与字符两层共用[编辑区间计算](../../src/kernel/adapters/tool/fs/merge/mergeEdits.ts)，先检查矩阵上限，再按共同祖先的位置合并。行内容不同才尝试字符级细化。字符区间仍重叠时保留冲突，工具不得写入部分结果。[边界测试](../../tests/unit/textCharacterMerge.test.ts)覆盖大段插入和超限拒绝。

记忆搜索和召回共用[检索条数上限](../../src/kernel/adapters/tool/memory/retrievalLimits.ts)。对候选内容的筛选走上下文模块的[检索入口](../../src/kernel/context/api/retrieval.ts)。

### 内置工具包

[ToolStackAssembler](../../src/kernel/config/toolStackAssembler.ts) 先校验决策引擎。自备工具端口保留宿主清单，只按需追加能力元数据。内置路径由 [BuiltinTools](../../src/kernel/composition/tools/builtinTools.ts) 组装，替代原先的 `ConfigToolRegistry`。这两个入口仅供仓内装配。

1. 实现放在 `src/kernel/adapters/tool`。工具名取自 `TOOL_NAMES`，定义和处理器由所属 [ToolPackage](../../src/kernel/adapters/tool/toolPackage.ts) 提供。新包在有序清单里显式接入，不通过导入副作用注册。
2. [安装器](../../src/kernel/adapters/tool/toolPackageInstaller.ts) 先拒绝重复包名，再从内到外组合装饰器，最后按清单顺序注册工具。父子任务写源码均先执行、再诊断、最后自验。[写后检查](../../src/kernel/composition/tools/writeChecks.ts) 只在对应能力可用时接入。
3. 内置工具重名会拒绝启动。`extraTools` 允许覆盖同名项，替换项移到表尾。全部注册后统一重建搜索索引，再标记延迟暴露。插件增删操作使用原表，读缓存只包在宿主执行端口外层。

工具包不裁决权限。落盘目标用 `FILE_WRITE_TOOL_NAMES`，状态修改按 `MUTATING_TOOL_NAMES` 及各工具语义核对。计划内可写计划，计划允许不能用来推断只读。联网检索和抓取仍须经过请求批准。调度器对变更工具和命中串行规则的工具设置屏障。

### 可选实现

工具清单只需声明。浏览器通过参数检查后才创建会话，Playwright 取消时不会切到 CDP 重试。未配置语言服务器时不注册 LSP 工具，首次查询才加载进程适配器，缺失命令会使查询失败。[媒体路由](../../src/kernel/config/mediaStackAssembler.ts)按格式分别加载 GIF 解码器和视频进程，指定的 FFmpeg 路径不可用时报告失败。主任务和子任务共用视频并发上限。加载边界由[包外宿主测试](../../tests/contract/sdkPackage.test.ts)核对。

## 配置

`config.tools` 提供工具端口，`config.extraTools` 提供附加工具，`config.toolCallTimeoutMs` 约束单次执行。

[工具配置切片](../../src/kernel/config/slices/toolSettingsSlice.ts)在启动时校验 4 项设置。宿主可以传入 `deferredTools` 字符串数组，文件不接受该项。文件的 `tools`、`decision` 和 `media` 分组分别接收 `toolCache`、`decisionEngine` 和 `media`。

读缓存默认关闭，显式上限须为正安全整数。文件可单独覆盖决策跟踪开关，合并后的决策配置须指定 `mode`。启用 `shadow` 或 `enforce` 时必须注入执行端口。媒体数值优先使用显式配置，其次取启动环境，最后使用出厂值。非有限数会被拒绝，超出范围的有限数由[媒体解析器](../../src/kernel/config/mediaConfigResolver.ts)限制在原有区间。

## 测试

核对允许与拒绝的实际执行次数、超时终止及请求结果配对。[目录工具包演练](../API_CONSUMERS.md#三项扩展演练)通过宿主端口验证审批结果。

```sh
npm test -- tests/contract/agentGateContract.test.ts tests/contract/runtimePortFailures.test.ts tests/property/toolRoundSanitizer.property.test.ts tests/unit/capabilityPorts.test.ts tests/unit/toolPackages.test.ts tests/integration/toolPackageExtension.test.ts tests/coverage/wave2/assembly-memory/configToolRegistry.coverage.test.ts tests/unit/adapterCompletions.test.ts tests/unit/loopResilience.test.ts
```
