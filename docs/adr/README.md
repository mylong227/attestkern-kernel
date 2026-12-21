# 架构决策记录（ADR）

本目录记录 AttestKernel 架构演进的决策，一页两页，含 Context / Decision / Status / Consequences。规范见 `ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md` 第 9–10 节。

| ADR | 主题 | 状态 | 关联阶段 |
| --- | ---- | ---- | -------- |
| [ADR-001](ADR-001-module-map-and-core-isolation.md) | 能力模块清单、依赖矩阵与 runtime-core 端口隔离 | Accepted | 0 / 3 / 4 |
| [ADR-002](ADR-002-config-single-source.md) | 配置单一来源 | Accepted | 1 |
| [ADR-003](ADR-003-static-rules-and-state-ownership.md) | 静态规则与状态生命周期归属 | Accepted | 2 |
| [ADR-004](ADR-004-public-api-layering.md) | 公开 API 三层与 runtimePublic 退役 | Accepted | 5 |
| [ADR-005](ADR-005-gates-tests-and-budget-migration.md) | 门禁/测试方向与体量预算迁移额度 | Accepted | 0 / 5 |
| [ADR-006](ADR-006-port-boundaries-and-sync-semantics.md) | 事件/审计/策略端口边界与同步语义 | Accepted | 3 / 4 |
| [ADR-007](ADR-007-core-concrete-dependency-elimination.md) | runtime-core 具体依赖归零的三分法与门禁 | Proposed | 4 |
| [ADR-008](ADR-008-coverage-evidence.md) | 覆盖率分层前的等效证据与豁免复核 | Accepted | 5 |

> ADR 记录决策。代码现状见[模块手册](../modules/README.md)和[架构快照](../ARCHITECTURE.md)，迁移进度见[优化待办](../OPTIMIZATION_BACKLOG.md)。规则变更须同步 `AGENTS.md`、`.agents/skills/coding-style/SKILL.md` 与随包 harness-core 技能。
