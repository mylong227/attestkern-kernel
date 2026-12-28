# 回合执行（runtime-core）

## 责任

组织会话、回合和单步执行，记录可回放的事件。

## 不变量

事件序号连续。已发起的工具调用必须有对应结果。取消后停止发起新副作用，当前回合的预算不得带入下一回合。

## 入口

宿主通过 `AttestKernel.create` 与 `runTask` 进入。[组合层](../../src/kernel/composition/agent.ts)按实例绑定日志、编号、存储和回合装配服务，`src/kernel/core/agent.ts` 持有会话，`src/kernel/core/stepRunner.ts` 负责模型调用边界。

[RuntimeStartupPorts](../../src/kernel/composition/runtimeStartupPorts.ts) 在启动时按类型化令牌绑定端口。核心直接使用装配结果。组合层提供 [Container](../../src/kernel/composition/container.ts)，宿主与扩展共享契约层的 [ServiceKey](../../src/contracts/ports/composition/serviceKey.ts) 和 [ServiceKeys](../../src/contracts/ports/composition/serviceKeys.ts)。`/runtime` 公开入口已退役，内部实现仍由仓内测试直接覆盖。扩展自定义服务名只在扩展接口内解析。

[AgentStepAssembler](../../src/kernel/composition/agentStepAssembler.ts) 在每个回合分别装配模型调用、上下文投影和工具执行。内部契约要求写出每个字段。可选端口未启用时显式传入 `undefined`，漏传字段会导致类型检查失败。

| 消费者 | 依赖与生命周期 |
| --- | --- |
| `StepRunner` | [模型调用](../../src/kernel/core/stepTypes/modelInvocationDeps.ts)使用主备模型、输出限制、流式观察和估算校准。与工具共用本轮取消信号。 |
| `StepContextBuilder` | [投影](../../src/kernel/core/stepTypes/contextProjectionDeps.ts)只接收已装配的检索、代码图和指令服务。与模型共用[会话状态](../../src/kernel/core/stepTypes/stepSessionDeps.ts)和[本轮预算](../../src/kernel/core/stepTypes/stepBudgetDeps.ts)，续跑时复用请求指纹，新建工具结果计量器。 |
| `StepToolExecutor` | [执行端口](../../src/kernel/core/stepTypes/toolBatchDeps.ts)、[安全证据](../../src/kernel/core/stepTypes/toolSecurityDeps.ts)和[输出处理](../../src/kernel/core/stepTypes/toolOutputDeps.ts)分别绑定。审批与指令通道共用挂起策略，审计和结果记录各自只接收所需字段。 |

旧单参数构造器经 [LegacyStepBindings](../../src/kernel/composition/legacyStepBindings.ts) 转换一次；生产装配直接传入模型参数和两个已装配的协作者。`/runtime` 公开入口已退役，转换仅留给仍直接导入组合层 `StepRunner` 的仓内测试。

### 状态与收尾

- [Agent](../../src/kernel/core/agent.ts) 持有跨回合共享的校准器、检查点和策略端口。登记会话后才绑定取消信号、持久化器和会话状态。装配失败也释放登记。已完成请求的读数只交付一次，计量端口抛错时向上传递。 [验证失败记录](../../src/kernel/core/session/sessionScopedState.ts)随会话保存。只有同一会话连续出现相同失败才提前停止修复，独立实例使用相同会话名也互不影响。
- [TurnRunner](../../src/kernel/core/turnRunner.ts) 为每次执行创建[回合进度](../../src/kernel/core/turnRunner/turnProgress.ts)。同一回合的各步共享两次重试额度，重试不增加已完成步数。每次尝试前先检查取消。每回合费用重新计量。步后依次检查自动快照、安排落盘、核对令牌和费用。两者同时超限时保留两种通知，停止原因优先记令牌超限。审批挂起保留待处理请求，跳过兜底总结。
- [StepToolExecutor](../../src/kernel/core/stepToolExecutor.ts) 每次调度创建[工具批次](../../src/kernel/core/loop/toolBatch.ts)。调度、审批、能力策略确认和执行共用生效的取消信号。执行前钩子返回后再次检查取消。正常结束按模型顺序写入调用与结果，取消或挂起只提交已完成的配对。每批结束时清空暂存并解除审批观察。
- [ToolResourceGate](../../src/kernel/core/toolResourceGate.ts) 使用[默认资源绑定表](../../src/kernel/core/toolResourceDomainBinding.ts)协调跨会话访问。浏览器操作和截图共用同一把写锁，防止一个会话截到另一个会话的页面。

[截断续写](../../src/kernel/core/stepRunner.ts)每次只回传最新片段，避免多次续写重复发送前文。最终正文直接拼接，未签名的推理内容按段换行。带签名的新片段单独保留，签名只随原文回传。空片段没有待完成的工具调用时停止续写，半截工具调用不会执行。[回归测试](../../tests/coverage/wave7/autonomy/core.coverage.test.ts)核对续写请求与最终会话事件。

## 配置

[主任务限额](../../src/kernel/config/slices/turnLimitsSlice.ts)在启动时校验。`maxSteps` 为 0 表示不限步数。`config.turnTokenBudget` 为正时优先使用该值，为 0 或未提供时使用环境预算。`config.turnCostEnvelopeUsd` 单独控制回合费用。已解析配置由运行实例持有。

## 测试

检查事件追加、取消传播、端口失败与并行实例隔离。两轮会话用例核对模型收到的工具结果、流式输出归属、钩子顺序、审计主体和预算重建。

```sh
npm test -- tests/contract/runtimePortFailures.test.ts tests/property/hashEventLog.property.test.ts tests/unit/turnCancellation.test.ts tests/unit/stepAssembly.test.ts tests/unit/stepFinalizeTools.test.ts tests/unit/agentSessionResourceCleanup.test.ts tests/coverage/wave6/core/turnRunner.coverage.test.ts tests/unit/toolCancellationFlush.test.ts tests/unit/toolCallPairs.test.ts tests/unit/interruptResume.test.ts tests/contract/replayDeterminism.test.ts
```
