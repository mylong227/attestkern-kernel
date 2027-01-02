# 模块手册

由 `npm run docs:modules` 生成。请编辑各模块页，在仓库根目录运行 `npm run build` 后执行页内测试。

按 [ADR-001](../adr/ADR-001-module-map-and-core-isolation.md) 划分 11 个逻辑模块。模块名用于说明责任边界。宿主导入路径见 [API](../API.md)。

| 模块 | 对应测试 |
| --- | --- |
| [纯计算基础（foundation）](foundation.md) | `jcs.property.test.ts`、`jcsConformance.test.ts` |
| [回合执行（runtime-core）](runtime-core.md) | `runtimePortFailures.test.ts`、`hashEventLog.property.test.ts`、`turnCancellation.test.ts`、`stepAssembly.test.ts`、`stepFinalizeTools.test.ts`、`agentSessionResourceCleanup.test.ts`、`turnRunner.coverage.test.ts`、`toolCancellationFlush.test.ts`、`toolCallPairs.test.ts`、`interruptResume.test.ts`、`replayDeterminism.test.ts` |
| [模型接入（model-access）](model-access.md) | `modelCapabilityMatrix.test.ts`、`modelSemanticParity.test.ts`、`modelAdapterRegistryInjection.test.ts`、`modelAdapterContract.test.ts`、`sdkPackage.test.ts`、`modelStreamIntegrity.test.ts`、`retryUsageMerge.test.ts`、`routePricingDefaults.test.ts`、`sseParser.test.ts` |
| [工具执行（tools）](tools.md) | `agentGateContract.test.ts`、`runtimePortFailures.test.ts`、`toolRoundSanitizer.property.test.ts`、`capabilityPorts.test.ts`、`toolPackages.test.ts`、`toolPackageExtension.test.ts`、`configToolRegistry.coverage.test.ts`、`adapterCompletions.test.ts`、`loopResilience.test.ts` |
| [上下文与记忆（context-memory）](context-memory.md) | `layeredCodeGraphScope.test.ts`、`deterministicCompressor.coverage.test.ts`、`modelRequestHash.property.test.ts`、`capabilityPorts.test.ts`、`repoMapContextEngine.coverage.test.ts` |
| [审批与隔离（policy-safety）](policy-safety.md) | `approvalPriority.property.test.ts`、`adapterCombinationGuard.test.ts`、`agentGateContract.test.ts`、`capabilityPorts.test.ts` |
| [审计与回执（audit-receipts）](audit-receipts.md) | `receiptSummary.test.ts`、`receiptTamper.test.ts`、`receiptsConcurrency.property.test.ts`、`receiptSignatureV2.test.ts`、`bootstrapEventPorts.coverage.test.ts`、`agentSessionResourceCleanup.test.ts` |
| [存储与恢复（persistence）](persistence.md) | `storageAppend.property.test.ts`、`sessionIntegrity.test.ts`、`capabilityPorts.test.ts` |
| [扩展与自治（extensions-autonomy）](extensions-autonomy.md) | `pluginRegistry.test.ts`、`pluginRegistryProfile.test.ts`、`capabilityPorts.test.ts` |
| [协议与宿主（protocols-host）](protocols-host.md) | `a2aProtocolContract.test.ts`、`agUiConformanceVerifier.test.ts`、`hostIntegrationExamples.test.ts`、`sdkPackage.test.ts`、`mcpTasksKernel.test.ts`、`latestProtocolKernel.test.ts`、`aguiServeWiring.test.ts`、`acpStdioKernel.test.ts`、`workbenchBridge.test.ts`、`moduleDependencyMatrix.test.ts` |
| [评测与维护（evaluation-ops）](evaluation-ops.md) | `mutationGate.test.ts`、`gkQuantile.property.test.ts`、`capabilityPorts.test.ts` |

## 仓内入口引用

按直接导入的文件去重，包含类型导入。未计入运行时拼接路径、测试夹具与仓外应用。零引用不能作为删除入口的依据。

| 入口 | 示例 | 集成测试 | 契约测试 |
| --- | ---: | ---: | ---: |
| 顶层 | 9 | 10 | 59 |
| `/package.json` | 0 | 0 | 0 |
| `/embed` | 2 | 2 | 22 |
| `/tools` | 0 | 0 | 1 |
| `/receipts` | 0 | 0 | 23 |
| `/sandbox` | 0 | 2 | 4 |
| `/governance` | 0 | 0 | 2 |
| `/mcp` | 0 | 2 | 8 |
| `/agui` | 0 | 0 | 2 |
| `/workbench` | 2 | 0 | 4 |
| `/workbench-view` | 0 | 0 | 0 |
| `/maintenance` | 1 | 1 | 1 |
| `/eval` | 0 | 0 | 4 |
| `/attestError.js` | 0 | 0 | 0 |

## 可复核清单

- `package.json` 声明 14 个导出键，含包元数据。顶层签名快照锁定 60 个符号；全部 13 个显式源码入口共记录 601 个导出符号与 2613 条声明。运行 `npm run api:check` 核验。
- `npm run mutation:gate` 在 6 个关键域运行 16 个变异。
- `defaults/v8-ignore-index.json` 登记 282 条指令，起止标记分别计数。运行 `npm run drift:check` 核对源码和索引。

参考[架构](../ARCHITECTURE.md)、[运维](../OPERATIONS.md)、[发布](../RELEASE.md)和[覆盖率决策](../adr/ADR-008-coverage-evidence.md)。
