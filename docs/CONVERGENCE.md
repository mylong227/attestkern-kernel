# 收敛基线

运行 `npm run drift:check` 查看当前实测值、上限和超限项。风险指标由 `defaults/convergence-budget.json` 管理，只降不升。源码、脚本与文档体量仅供观察，不参与失败判定或预算写回。旧版迁移台账与额度说明见 [ADR-005](adr/ADR-005-gates-tests-and-budget-migration.md)。

## 结构约束

- 工具调用经 `StepToolExecutor`，非工具副作用经 `EffectExecutor`。审批、沙箱、取消和审计不能被绕开。
- `SessionStateStore` 保存跨回合状态，`TurnPolicy` 管理单个回合的步数、预算与限制。生命周期见[架构](ARCHITECTURE.md)。
- 配置按字段确定唯一校验方，已迁入切片的字段由切片负责。配置表由源码生成，`npm run config:consumer:check` 校验消费者。
- 行为变更需要契约和失败场景验证。按[模块手册](modules/README.md)查找对应测试。

## 风险指标

| 范围 | 指标 | 核对内容 |
| --- | --- | --- |
| 公开面 | `pkg.subpaths` | `package.json#exports` 的键。符号签名另由 `npm run api:check` 校验 |
| 配置 | `config.envNames`、`config.envSites`、`config.bareReads`、`config.fields` | 环境变量名、读取位置、绕过分区的访问和字段范围 |
| 回合 | `core.turnWiringFields`、`core.turnLedgerWriters` | 回合装配字段和账本外的用量累加 |
| 错误 | `errors.bareThrows`、`errors.unknownSites` | 裸抛和未分类错误 |
| 测试 | `tests.sourceText`、`tests.v8Ignores`、`tests.v8IgnoreUnindexed` | 源码文本测试、覆盖率豁免及无效索引。每条指令按 [ADR-008](adr/ADR-008-coverage-evidence.md) 复核 |
| 验证 | `verify.gates`、`verify.checks` | 验证阶段和实际执行的检查 |
| 可达性 | `reach.indexUnreachableLines` | 从顶层入口不可达的代码，另见[接线说明](WIRING.md) |

## 验收

在仓库根目录执行。先定位具体超限项并修复，再检查预算差异。不得通过增加豁免、提高上限或降低覆盖率门槛使验证通过。

```sh
npm run drift:check
npm run docs:modules:check
npm run verify
npm run bench:behavior
```

`bench:behavior` 单独核对固定场景和参考解。真实模型评测使用 `npm run eval:longtasks`，需要凭据且可能产生费用，未包含在 `verify` 中。
