# 工具执行（tools）

## 责任

把模型的工具请求分派给宿主实现，向会话记录执行结果。

## 不变量

审批、沙箱、授权、串行屏障和计划模式各自生效。未放行时不得执行工具。超时中止工具，并按调用标识返回一次失败结果。

## 入口

通过顶层 `ToolPort` 注入，内置工具从 `@attestkern/kernel/tools` 选取。执行保护见 `src/kernel/core/loop/toolExecutionGuard.ts`。

## 配置

`config.tools` 提供工具端口，`config.extraTools` 提供附加工具，`config.toolCallTimeoutMs` 约束单次执行。

## 测试

核对允许与拒绝的实际执行次数、超时终止及请求结果配对。

```sh
npm test -- tests/contract/agentGateContract.test.ts tests/contract/runtimePortFailures.test.ts tests/property/toolRoundSanitizer.property.test.ts
```
