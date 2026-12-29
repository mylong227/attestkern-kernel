# 扩展与自治（extensions-autonomy）

## 责任

装载明确启用的技能与插件，管理扩展能力的可用范围。

## 不变量

注册不能隐式扩大授权。扩展提供的工具继续经过统一执行链。缺失必需依赖时不得报告安装成功。

## 入口

宿主通过 `AttestKernel.create` 传入已选择的能力。插件登记实现见 `src/kernel/plugin/pluginRegistry.ts`。内部注册表不作为 SDK 入口。

仓内装配入口 [ExtensionContribution.bind](../../src/kernel/plugin/extensionContribution.ts) 在工具模块之后安装。没有钩子时可启动，提供钩子时须同时支持 `add`、`pre` 和 `post`，保留宿主注入的实例。

[工作流工具](../../src/kernel/autonomy/tools/workflow)由扩展模块实现，经 [AgentTools](../../src/kernel/composition/tools/agentTools.ts) 注册到统一执行链。子代理和工作流经 [SubagentExecutionPorts](../../src/contracts/ports/subagent/subagentExecutionPorts.ts) 取得子代工厂。独立宿主仍以 `new WorkflowRunner(ports, options)` 创建工作流，由 [`/runtime` 入口](../../src/kernel/composition/workflowRunner.ts)注入同一装配逻辑。

[插件装配](../../src/kernel/config/pluginStackAssembler.ts)在启动时固定权限和环境。仅显式启用后才提供装载句柄，调用 `loadInstalled()` 时加载目录读取器和 Worker 实现。远程插件仍受来源、权限与沙箱检查，缺失必需沙箱时拒绝启动。

[远程插件恢复](../../src/kernel/plugin/worker/pluginWorkerRecovery.ts)只在投递前重启进程。并发调用共享重启，取消一个调用不会影响其他调用。每次启动都建立独立会话，宿主只向原进程返回能力调用的结果。旧进程迟到的退出和错误事件不会改变新进程的状态。停机会取消退避、等待激活退出，并回收已注册的工具。工具投递后若进程失效且未收到成功回执，宿主返回 `WORKER_RESULT_UNKNOWN`，不自动重发。请先核对操作结果再决定是否重试。

插件可以按名称发布和订阅自有服务。`port.tools` 和 `port.sandbox` 由宿主注册，插件不能抢注或替换。直接读取工具和通过 `onService` 立即或稍后收到工具，拿到的是同一份[受限视图](../../src/kernel/plugin/pluginServiceContainer.ts)，禁止直接执行。详见[通知与权限测试](../../tests/coverage/wave2/plugin-media/pluginManager.test.ts)。

## 配置

`config.skills` 传入技能集合。工作区发现的扩展还要受宿主信任与审批策略限制。

[扩展配置切片](../../src/kernel/config/slices/extensionSettingsSlice.ts)在启动时校验插件、演化奖励和能力策略，三者均须显式启用。文件的 `plugins` 分组容纳 `plugin` 和 `capability`，`evolution` 分组容纳 `evolutionRlvr`。受限工作区不能通过项目配置启用这些能力。

插件只接受已登记的权限。演化自动执行需要单独开启 `autoRun`，奖励和增益阈值允许 0。能力的信任档与隔离档只能收紧默认值，`sources` 当前只校验和传递路径。

## 测试

核对插件登记、重复项和配置档位的可见范围。

```sh
npm test -- tests/unit/pluginRegistry.test.ts tests/coverage/adapters/pluginRegistryProfile.test.ts tests/unit/capabilityPorts.test.ts
```
