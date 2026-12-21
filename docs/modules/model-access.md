# 模型接入（model-access）

## 责任

将宿主请求交给选定的模型适配器，汇总尝试次数与用量。

## 不变量

重复适配器标识在装配时拒绝。失败注册不能改变默认表。取消停止后续尝试，已发生的用量仍要计入。

## 入口

从 `@attestkern/kernel` 注入 `ModelPort`。注册表工厂由 `@attestkern/kernel/adapters` 导出，实现见 `src/kernel/adapters/model/modelAdapterRegistry.ts`。

## 配置

`model` 接收端口或已配置的模型标识。`config.modelRetryMaxAttempts` 和 `config.modelRetryBaseDelayMs` 控制重试。凭据留在启动层。

## 测试

检查模型创建、错误返回和重名冲突后的重新注册。

```sh
npm test -- tests/unit/modelAdapterRegistryInjection.test.ts tests/unit/modelAdapterContract.test.ts tests/contract/sdkPackage.test.ts
```
