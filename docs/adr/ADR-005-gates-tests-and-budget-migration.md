# ADR-005: 门禁/测试方向与体量预算迁移额度

- 状态：Accepted（2026-12-19）
- 决策者：架构负责人
- 关联：ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md §10、§9.2 任务6、§12；AGENTS.md §6
- 取代：无

## Context

现有门禁很强但衡量了错误的形状：`god:check` 的 968 个类恰好顶到 699/700 行、24 方法、150/150 最长方法（阈值驱动停在门槛）；`style:check` 禁 `function` 却没禁止 398 个静态类把流程藏起来；`arch:check` 只到四层+文件环，识别不出“core import 具体安全实现”；DRIFT 20 项含 `src.files`/`src.lines`/`src.exportClasses`/`scripts.lines`/`docs.bytes` 等体量项，notes 允许反复上调并以叙事说明“旧值不可达”，激励拆小文件躲避、压注释/文档。

同时结构体现量预算已零余量（复核时 `src.files` 2954/2954、`src.exportClasses` 968/968、`src.lines` 201556/201560），而阶段 1 必须新增 slice/compose 文件——“完全不新增任何预算”与实施不可能同时成立。另一方面 `config.envSites=1`、`config.bareReads=0`、`errors.bareThrows=0`、`errors.unknownSites=0`、`tests.sourceText=0` 是测具体风险的好指标，应保留。

## Decision

1. **保留/升级**：`arch:check` 保留四层+文件环，升级为能力模块矩阵（含公开入口、`import type` 穿透检查），输出核心具体依赖数/模块 SCC；`boundary:check` 保留并增加导出/静态解析，不靠文本正则允许 barrel 穿透；`mutation`/`conformance`/`stress`/`behavior` 保留并在每阶段运行；安全/并发/回执/压缩/协议门禁不可协商。
2. **降级/退役**：`god:check`、`style:check` 保留为临时防爆炸/危险 API 检查，不作为成功 KPI；DRIFT 中 `src.lines/files/exportClasses/scripts.lines/docs.bytes` 已退役为只观察（2026-12-21 阶段5实施：`DriftMetric.observeOnly`，仍打印实测但不参与阻断/预算写回），配置项数改用“无主字段=0”代替字段总数；覆盖率改分层（核心不变量/安全/审计严格地板，低风险 UI/文本/适配器不追求 99%），`vitest.config.ts` 全局 99% 的调整须先有替代测据并经 ADR，不得单纯为过门禁降阈值。
3. **新增 fitness functions（少而硬）**：
   - 模块依赖矩阵：模块只能依赖声明模块的 `api`；`runtime-core` 仅 foundation+端口；`import type` 穿透内部也红；跨模块 SCC 必须为 0。检查读 TS 模块解析/公开入口，不靠目录前缀猜测。
   - 公开面边界：稳定/扩展入口只能显式 named export；`export *` 禁用于内部 barrels；内部模块路径不在 package `exports`；新增公开符号有 API diff 记录。
   - 不纯静态服务清单：静态类直接 import I/O/env/time/随机/具体 adapter 或持有非只读 static 字段即红，除非在组合根/平台 adapter 明确允许清单并过期复审；纯静态/math 类不误报。
   - 配置 owner/consumer 完整：每字段在唯一 slice 有 schema/default/env/validate/docs/consumer；运行时层不得 import env 读取实现；无消费者/未知键静默忽略即红。
   - 扩展变更面/消费者契约：假 provider/tool/protocol 模板夹具在 CI 中只改自己模块即可通过；每个公开端口有消费者侧合同测试（错误/取消/超时/失败闭）。
   - 性能/资源基线：冷启动、每回合额外开销、内存、缓存并发隔离为可观察指标；先测基线再定容差，重构 PR 不得统计显著回退。
4. **风险指标不得上调**：`config.envSites`、`config.bareReads`、`errors.bareThrows`、`errors.unknownSites`、`tests.sourceText` 等安全/风险指标不得上调；安全/回执/压缩/协议不变量测试不得删或改期望过关；不新增 v8 ignore、不降覆盖/安全阈值、不上调 drift 预算来过门禁。
5. **体量预算一次性迁移额度**：仅对 `src.files/lines/exportClasses/docs.bytes` 等结构体现量指标设**一次性、有 owner、有到期阶段、须记录旧值为何不可达**的迁移额度；优先同 PR 删除/合并旧文件做到净零；禁止 `drift:update` 自动提额或借额度夹带业务新增；阶段 5 退役体量指标时一并删除额度（已实施：上述 5 项预算条目已移除，note 提额通道随之关闭；阶段 1 新增 slice 走额度或同 PR 净零的历史约束仅作叙事）。
6. **测试策略**：测试金字塔改为模块契约三角（domain pure property/边界 + application service fake ports 失败/并发 + public entry e2e/conformance）；fake 通过构造/端口注入，不靠静态字段；并发测试同时实例化两个 Runtime/Session 验证隔离；负面测试优先（配置非法/权限拒绝/缺证书/超时取消/部分写入/回执篡改/预算超限）；测试迁移顺序随阶段推进，不在最后补测试。
7. **Definition of Done**：行为（原测试+新契约/负例全绿、不变量未变、verify 全绿且未靠新增 ignore/预算上调过关）、结构（依赖矩阵无新增违规、无非纯静态服务/隐藏全局状态、无新公开符号泄漏）、配置（字段单源、有 owner/consumer、解析/默认/文档/测试完整）、性能（无回归、缓存收益实测）、维护（旧路径删除或登记到期、文档/ADR 一致）、证据（扩展演练/依赖报告/测试结果可复现）六项同时满足才关闭工作包。

## Consequences

- 正面：门禁从“凑体量”转向“防真实风险”，且难以被一次性结构重命名绕过；测试从绑定实现改为守契约，结构迁移不再被迫改数百测试。
- 代价：新 fitness functions 需先做“不阻断报告基线”确认数据正确再对新增违规阻断（阶段 0 报告、阶段 3/5 强制）；覆盖率分层调整须谨慎，不能无替代测据直接降。
- 顺序：阶段 0 只定方向与一次性额度规则；体量指标退役、符号快照、分层覆盖在阶段 5 实施。评审现在即按新规则拒绝新增违规，未机器化规则登记为迁移任务。
- 实施记录（2026-12-21，体量项退役第一刀）：`DriftMetric.observeOnly` 落地，5 项体量指标（`src.lines/files/exportClasses/docs.bytes/scripts.lines`）转只观察——`problemsOf` 跳过、`nextBudgetOf` 不写回、`render` 标「观察」；预算条目移除，note 提额通道关闭。取代旧规则：体量预算是成功 KPI、可凭理由上调。迁移影响：刚清偿的 `ConfigFactory.build` 透传修复曾为 3 行注释提额，此通道已关闭；风险指标 15 项仍只降不升。待办：阶段 5 继续把 `config.fields` 总数改为「无主字段=0」、覆盖率改分层地板、稳定入口符号快照。
- 阶段 5 后续决定见 [ADR-008](ADR-008-coverage-evidence.md)。顶层签名已由 `npm run api:check` 校验，当前覆盖率门槛保持不变。

## 历史收敛记录

以下台账保留自旧版 `docs/CONVERGENCE.md`，记录当时的状态。现行入口、配置归属和统计见[架构](../ARCHITECTURE.md)、[收敛基线](../CONVERGENCE.md)和[模块手册](../modules/README.md)。

| # | 事项 | 状态 | 落点 |
| - | ---- | ---- | ---- |
| 1 | 删除死代码与未接线栈 | ✅ | `src.*` 预算下降；零入边台账见 [WIRING.md](../WIRING.md) |
| 2 | 修三条副作用旁路 | ✅ | 长时程验证 / workflow 隔离提交 / `plan_present` 全过门禁且可取消 |
| 3 | `Session` 聚合根 | ✅ | `SessionSlotRegistry` 已删除；`SessionStateStore` 存 `Session` 聚合，LRU 驱逐真正关闭 |
| 4 | `TurnPolicy` + `Executor` | ✅ 双入口 | 工具走 `ToolExecutionGate`，非工具走 `EffectExecutor` |
| 5 | 配置单源 | ✅ | env 单入口、`runtime.config` 裸读 0；配置文件 19 语义段（`ConfigFileCodec`，旧扁平兼容） |
| 6 | 文本回归 TS | ✅ | `KernelTexts.get` 调用点 0，文案在调用点内联 |
| 7 | 子路径收敛 | ✅ | 18 条（2 根 + 16 curated；深路径 0）；由 `api:check` 与导出闭包检查核对 |
| 8 | 行为基准 | ✅ | 40 fixture 摘要 + 参考解自检（`bench/behavior-baseline.json`，CI 跑）；真实模型基线 `bench/longtask-model-baseline.json` |
| 9 | 默认路径外代码 | ✅ | 索引不可达文件（数量以 `offpath:check` 输出为准）由 `offpath-policy.json` 逐文件登记；未登记即红 |
| 10 | 裸 throw 清零 | ✅ | 512 → 0（`AttestError`）；`errors.bareThrows` 棘轮锁 0 |
| 11 | 语义错误码 | ✅ | 五批迁移完成，`errors.unknownSites` 已清零并棘轮锁 0（`ErrorCode.UNKNOWN` 新代码禁用） |

**残余**：配置删减需产品决定；真实模型跑分需凭据（CI 不复跑以免产生费用）。

`83e29c96` 接入外部策略、记忆隔离、评测契约与证据绑定，增加源码 1061 行、10 个文件、
4 个导出类、3 个配置字段及文档 1632 字节的预算。独立运行协议矩阵增加脚本预算 329 行、
1 个阶段和 1 项检查。
