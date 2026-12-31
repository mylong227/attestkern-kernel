# 架构决策（ADR）

| ADR | 主题 | 状态 |
| --- | ---- | ---- |
| [ADR-001](ADR-001-module-map-and-core-isolation.md) | 能力模块清单、依赖矩阵与 runtime-core 端口隔离 | Accepted |
| [ADR-002](ADR-002-config-single-source.md) | 配置单一来源 | Accepted |
| [ADR-003](ADR-003-static-rules-and-state-ownership.md) | 静态规则与状态生命周期归属 | Accepted |
| [ADR-004](ADR-004-public-api-layering.md) | 公开 API 三层与 runtimePublic 退役 | Accepted |
| [ADR-005](ADR-005-gates-tests-and-budget-migration.md) | 质量检查、测试与风险预算 | Accepted |
| [ADR-006](ADR-006-port-boundaries-and-sync-semantics.md) | 事件/审计/策略端口边界与同步语义 | Accepted |
| [ADR-007](ADR-007-core-concrete-dependency-elimination.md) | runtime-core 具体依赖归零的三分法与门禁 | Proposed |
| [ADR-008](ADR-008-coverage-evidence.md) | 覆盖率分层前的等效证据与豁免复核 | Accepted |

代码现状见[模块手册](../modules/README.md)和[架构快照](../ARCHITECTURE.md)。规则变更须同步 `AGENTS.md`、`.agents/skills/coding-style/SKILL.md` 与随包 harness-core 技能。
