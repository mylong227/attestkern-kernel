# ADR-005 质量检查、测试与风险预算

- 状态：Accepted（2026-12-19）
- 决策者：架构负责人
- 关联：[AGENTS.md](../../AGENTS.md) §6
- 取代：无

## Context

文件数、行数或类数量无法直接反映模块耦合和行为风险。检查重点放在实际依赖、公开签名、配置消费者和安全不变量上。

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
5. **体量仅供观察**。`src.files`、`src.lines`、`src.exportClasses`、`docs.bytes` 和 `scripts.lines` 只展示实测值，不写入预算，不接受提额。
6. **测试策略**：测试金字塔改为模块契约三角（domain pure property/边界 + application service fake ports 失败/并发 + public entry e2e/conformance）；fake 通过构造/端口注入，不靠静态字段；并发测试同时实例化两个 Runtime/Session 验证隔离；负面测试优先（配置非法/权限拒绝/缺证书/超时取消/部分写入/回执篡改/预算超限）；测试迁移顺序随阶段推进，不在最后补测试。
7. **Definition of Done**：行为（原测试+新契约/负例全绿、不变量未变、verify 全绿且未靠新增 ignore/预算上调过关）、结构（依赖矩阵无新增违规、无非纯静态服务/隐藏全局状态、无新公开符号泄漏）、配置（字段单源、有 owner/consumer、解析/默认/文档/测试完整）、性能（无回归、缓存收益实测）、维护（旧路径删除或登记到期、文档/ADR 一致）、证据（扩展演练/依赖报告/测试结果可复现）六项同时满足才关闭工作包。

## Consequences

- 正面：门禁从“凑体量”转向“防真实风险”，且难以被一次性结构重命名绕过；测试从绑定实现改为守契约，结构迁移不再被迫改数百测试。
- 代价：新 fitness functions 需先做“不阻断报告基线”确认数据正确再对新增违规阻断（阶段 0 报告、阶段 3/5 强制）；覆盖率分层调整须谨慎，不能无替代测据直接降。
- 覆盖率门槛与豁免复核见 [ADR-008](ADR-008-coverage-evidence.md)，风险指标和评审要求见[收敛基线](../CONVERGENCE.md)。
