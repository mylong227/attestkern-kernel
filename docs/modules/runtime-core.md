# 回合执行（runtime-core）

## 责任

组织会话、回合和单步执行，记录可回放的事件。

## 不变量

事件序号连续。已发起的工具调用必须有对应结果。取消后停止发起新副作用，当前回合的预算不得带入下一回合。

## 入口

宿主通过 `AttestKernel.create` 与 `runTask` 进入。`src/kernel/core/agent.ts` 持有会话，`src/kernel/core/stepRunner.ts` 负责模型调用边界。

## 配置

通过 `maxSteps` 限制步数，通过 `config.turnCostEnvelopeUsd` 传入回合费用上限。已解析配置由运行实例持有。

## 测试

检查事件追加、取消传播、端口失败与并行实例隔离。

```sh
npm test -- tests/contract/runtimePortFailures.test.ts tests/property/hashEventLog.property.test.ts tests/unit/turnCancellation.test.ts
```
