# 评测与维护（evaluation-ops）

## 责任

评估执行质量和资源使用，提供运行观测与维护入口。

## 不变量

验证先通过未变异基线。变异无法应用、守卫缺失或测试未能发现错误时门禁失败。评测数据不得改变生产审批策略。

## 入口

评测和维护分别通过 `@attestkern/kernel/eval`、`@attestkern/kernel/maintenance` 接入。变异清单见 `src/kernel/eval/statistics/mutationGate.ts`。

## 配置

宿主用 `telemetry` 选择运行观测。仓库的覆盖门槛由 `vitest.config.ts` 管理，变异测试使用独立临时副本。

## 测试

先检查守卫存在性和统计性质，再运行 `npm run mutation:gate` 验证真实变异。

```sh
npm test -- tests/unit/mutationGate.test.ts tests/property/gkQuantile.property.test.ts
```
