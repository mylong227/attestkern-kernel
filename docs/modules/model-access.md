# 模型接入（model-access）

## 责任

将宿主请求交给选定的模型适配器，汇总尝试次数与用量。

## 不变量

重复适配器标识在装配时拒绝。失败注册不能改变默认表。取消停止后续尝试，已发生的用量仍要计入。

## 入口

从 `@attestkern/kernel` 注入 `ModelPort`。注册表工厂由 `@attestkern/kernel/adapters` 导出，实现见 `src/kernel/adapters/model/modelAdapterRegistry.ts`。

[包外演练](../../tests/fixtures/sdk-consumer/modelRegistry.mjs)在独立注册表注册 `sdk-probe`，取出工厂创建模型，交给 `AttestKernel.create` 运行一轮。无需修改核心和中央配置。注册表固定每条规格并拒绝重复标识。文件配置里的内置标识仍由 `MODEL_ADAPTER_IDS` 约束，新增内置协议需同步 [适配器清单](../../src/kernel/adapters/model/modelAccessContribution.ts)及端点数据。

- [ConfigBuilder.buildRouterAdapter](../../src/kernel/config/configBuilder.ts) 按路由条目、`providerPresets`、`endpointDefaults` 的顺序选择端点。预设与缺省端点分别读取 `defaults/providers.json` 和 `defaults/endpoints.json`。
- `BudgetModelAssembler` 装配预算，`RoutePricing` 选费率，`BudgetedModel` 和 `CostBudget` 管理预留与结算。`RetryingModel` 合并重试用量，取消走 `CancelledModelCallError`。
- `ModelRequestGuard`、`RequestStallGuard` 管请求与停滞，`ModelHttpErrors` 归类 HTTP 错误，`SseParser`、`SseFrames` 解析事件流。聊天补全、Responses、Anthropic、Gemini 和 llama.cpp 各自保留请求格式、工具增量、结束标识与用量解码。

## 配置

`model` 接收端口或已配置的模型标识。`config.modelRetryMaxAttempts` 和 `config.modelRetryBaseDelayMs` 控制重试。凭据留在启动层。

## 测试

检查模型创建、错误返回和重名冲突后的重新注册。

```sh
npm test -- tests/unit/modelAdapterRegistryInjection.test.ts tests/unit/modelAdapterContract.test.ts tests/contract/sdkPackage.test.ts tests/unit/modelStreamIntegrity.test.ts tests/unit/retryUsageMerge.test.ts tests/unit/routePricingDefaults.test.ts tests/unit/sseParser.test.ts
```
