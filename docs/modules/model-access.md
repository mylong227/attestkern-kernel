# 模型接入（model-access）

## 责任

将宿主请求交给选定的模型适配器，汇总尝试次数与用量。

## 不变量

重复适配器标识在装配时拒绝。失败注册不能改变默认表。取消停止后续尝试，已发生的用量仍要计入。

## 入口

从 `@attestkern/kernel` 注入 `ModelPort`。模型注册表实现见 `src/kernel/adapters/model/modelAdapterRegistry.ts`，旧的 `/adapters` 公开入口已退役；仓内扩展和诊断测试直接导入实现。

[单元演练](../../tests/unit/modelAdapterRegistryInjection.test.ts)在独立注册表注册 `sdk-probe`，取出工厂创建模型；[包外测试](../../tests/contract/sdkPackage.test.ts)验证宿主经顶层 SDK 运行。无需修改核心和中央配置。注册表固定每条规格并拒绝重复标识。文件配置里的内置标识仍由 `MODEL_ADAPTER_IDS` 约束，新增内置协议需同步 [适配器清单](../../src/kernel/adapters/model/modelAccessContribution.ts)及端点数据。

- [ConfigBuilder.buildRouterAdapter](../../src/kernel/config/configBuilder.ts) 按路由条目、`providerPresets`、`endpointDefaults` 的顺序选择端点。预设与缺省端点分别读取 `defaults/providers.json` 和 `defaults/endpoints.json`。
- [RouterEntryPricing](../../src/kernel/adapters/model/routerEntryPricing.ts)归一化每千或每百万 token 的价格。路由与预算都调用它，随包价格表也复用其有限数和非负检查。`RoutePricing` 选费率，`BudgetedModel` 和 `CostBudget` 管理预留与结算。
- [ModelTransportStack](../../src/kernel/adapters/model/modelTransportStack.ts)在单次计费层外依次包装重试和熔断。每次调用独立预占额度，失败时已知用量立即入账，成功时缺失的用量先估算再合并。预算拒绝不计入下游故障。取消走 `CancelledModelCallError`。缺省适配器标识沿用模型注册表的 `MOCK_ADAPTER_ID`。
- `ModelRequestGuard`、`RequestStallGuard` 管请求与停滞。调用方取消与空闲超时以先发生者为准，取消后到达的计时回调不能触发重试。`ModelHttpErrors` 归类 HTTP 错误，`SseParser`、`SseFrames` 解析事件流。聊天补全、Responses、Anthropic、Gemini 和 llama.cpp 各自保留请求格式、工具增量、结束标识与用量解码。

## 配置

`model` 接收端口或已配置的模型标识。`config.modelRetryMaxAttempts` 和 `config.modelRetryBaseDelayMs` 控制重试。凭据留在启动层。

[模型路由切片](../../src/kernel/config/slices/modelRoutingSlice.ts)接收 `reasoning`、`modelRouter` 和 `routePricing`。前两项沿用文件的 `model` 分组。完整路由必须有受支持的策略和至少一个候选模型。宿主价目表按每百万 token 计价，优先于条目价格。条目也兼容每千 token 价格，同一条目不得混用两套单位。

预算以模型名查价。同名条目可以使用不同厂商，但换算后的输入、输出、缓存读写单价必须一致，也可以全部省略。若定价不同，请给模型使用不同名称。`roles` 中写明的目标必须出现在 `entries` 中，未配置映射的角色在 `by-role` 下仍使用首个候选。

## 测试

检查模型创建、错误返回和重名冲突后的重新注册。

```sh
npm test -- tests/unit/modelAdapterRegistryInjection.test.ts tests/unit/modelAdapterContract.test.ts tests/contract/sdkPackage.test.ts tests/unit/modelStreamIntegrity.test.ts tests/unit/retryUsageMerge.test.ts tests/unit/routePricingDefaults.test.ts tests/unit/sseParser.test.ts
```
