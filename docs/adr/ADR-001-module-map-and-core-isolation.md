# ADR-001: 能力模块清单、依赖矩阵与 runtime-core 端口隔离

- 状态：Accepted（2026-12-19）
- 决策者：架构负责人
- 关联：ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md §2.2、§3 P0-1、§9.2、§9.5/9.6
- 取代：无（首个模块边界 ADR）

## Context

当前 `arch:check` 在文件级报 0 环、0 跨层违规，但把运行时依赖聚合到 `kernel/<领域>` 后有 27 个子系统落在同一强连通分量，`kernel/core` 直接 import config、context、security、receipts、skill、governance 等具体实现。文档宣称“core 只认端口”，实际主循环把安全台账、校准器、审批策略、回执记录器、技能注册表等具体类型 new 进字段。`StepRunnerDeps` 57 个字段是这一模式的结果。

粗层四层（contracts/kernel/protocols/host）的划分不足以表达子域边界：只要不跨层，任何 kernel 模块都能互相 import。需要在“目录暂不搬迁”的前提下，先定义可执行的逻辑模块边界与允许依赖方向。

## Decision

<!-- module-list -->
1. 以下逻辑模块标识责任边界，实际源码和包入口见[模块手册](../modules/README.md)。模块清单包括 `foundation`、`runtime-core`、`model-access`、`tools`、`context-memory`、`policy-safety`、`audit-receipts`、`persistence`、`extensions-autonomy`、`protocols-host`、`evaluation-ops`。
2. 允许依赖方向：
   - `foundation` 只依赖自己；无业务、无 I/O、无进程环境。
   - `runtime-core` 只依赖 `foundation` 与**自己声明的端口**（端口归消费方公开面，当前 `contracts/ports/**` 已声明端口沿用）。禁止 import 具体 config/adapter/security/receipts/context/policy/skill/governance 实现、协议实现，禁止运行时读 env；`import type` 也不得指向具体实现模块。
   - 能力模块只依赖自身实现、`foundation`、其他模块**公开 api/端口**；禁止相对路径/绝对内部路径穿透。
   - `protocols-host` 只依赖公开 `HostFacade`/`AgentPort`，不 import kernel 内部；`protocolsSupport` 支撑面已删除，不得重建。
   - 跨模块依赖图必须无环。
3. 当前目录到逻辑模块的**临时归属**（过渡清单，不是已搬迁）：
   - `src/kernel/core/**` → runtime-core
   - `src/contracts/**` → 跨模块纯契约/端口
   - `config/**`、`composition/**`、`bootstrap/**` → 启动/组合层
   - `adapters/model/**` → model-access；`adapters/tool/**` → tools
   - `context|retrieval|search/**` → context-memory
   - `security/**` 及 approval/sandbox/policy 适配器 → policy-safety
   - `receipts|governance/**` → audit-receipts
   - `adapters/storage/**` → persistence
   - `protocols|workbench/**`、`adapters/mcp/**` → protocols-host
   - `plugin|skill|autonomy|evolution|capability/**` → extensions-autonomy
   - `eval|observability|maintenance/**` → evaluation-ops
   - 其余目录暂未归属。
4. 现有跨边界违规是**迁移债务清单**，不是永久许可；只减不增。阶段 1–2 的局部改造不得新增 core→具体实现的依赖。
5. 不在本阶段拆微服务、不引入服务总线或 DI 框架。理由：本系统的复杂度集中在安全/回执/并发/取消/事件顺序，进程内调用便于保持裁决同步性与回执顺序；模块化收益来自可执行边界，不来自网络边界。拆分布式服务会引入延迟、一致性与运维成本而不解决当前问题。

## Consequences

- 正面：给出可执行的边界判据，让阶段 3–4 的 core 隔离有明确终点；扩展演练（provider/tool/protocol）可用“是否修改 core/中央注册”验收。
- 代价：迁移期需为未切模块保留旧装配与对照测试；目录归属是临时的，后续搬目录须 `git mv` 保持历史、且一模块一 PR。
- 门禁现状：现有 `arch:check` 只到四层+文件环，**尚不能**强制本矩阵。阶段 0 先建不阻断的报告基线，阶段 3 后升级为能力模块矩阵检查（见 ADR-005）。评审现在即按此拒绝新增违规。
- 端口缺陷：当前 `runtime-core` 对 config/security/receipts/context 的具体依赖数量作为基线度量记录在 `.tmp/baseline/`，迁移目标是 0。
