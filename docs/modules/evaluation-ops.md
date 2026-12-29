# 评测与维护（evaluation-ops）

## 责任

评估执行质量和资源使用，提供运行观测与维护入口。

## 不变量

验证先通过未变异基线。变异无法应用、守卫缺失或测试未能发现错误时门禁失败。评测数据不得改变生产审批策略。

## 入口

评测和维护分别通过 `@attestkern/kernel/eval`、`@attestkern/kernel/maintenance` 接入。变异清单见 `src/kernel/eval/statistics/mutationGate.ts`。

[ServeInstance](../../src/kernel/maintenance/serveInstance.ts) 按登记路径加跨进程锁。清扫在锁外检查进程，取得锁后核对原始记录。记录已变更或锁正被占用时跳过删除。只读演练不加锁、不写文件。

仓内装配入口 [EvaluationContribution.bind](../../src/kernel/observability/evaluationContribution.ts) 依赖上下文记忆和工具。主运行时分别创建上下文缓存与工具结果预算的计量账本，缺任一记录端口都拒绝启动。子代理清单不重复安装。

[审计包和 AAT 导出](../../src/kernel/bootstrap/attestKernel.ts)共用可靠性摘要，只在宿主传入报告时加载评测实现。启动仍会检查运行时需要的计量端口。

## 配置

宿主省略 `telemetry` 时沿用 `config.runtimeTelemetry`。传入 `false` 可关闭遥测，传入服务可覆盖原端口，传入 `true` 或路径选项则使用文件遥测。[装配器](../../src/kernel/bootstrap/telemetryInstaller.ts)在初始化回执前区分端口与路径选项。端口须提供 `record`、`read`、`verify`，实例由宿主管理。

仓库的覆盖门槛由 `vitest.config.ts` 管理，变异测试使用独立临时副本。

## 测试

先检查守卫存在性和统计性质，再运行 `npm run mutation:gate` 验证真实变异。

```sh
npm test -- tests/unit/mutationGate.test.ts tests/property/gkQuantile.property.test.ts tests/unit/capabilityPorts.test.ts
```
