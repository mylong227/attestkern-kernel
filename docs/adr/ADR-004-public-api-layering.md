# ADR-004: 公开 API 三层与 runtimePublic 退役

> **2026-12-25 更新（已执行）**：`src/runtimePublic.ts`、`src/adaptersPublic.ts`、`src/contracts/public.ts`、`src/protocolsPublic.ts` 及 `package.json` 的四个对应 exports 已删除；本 ADR 的退役目标已经落地，以下保留原始审计和决策记录。`/runtime` 的单参数 `StepRunner` 转换仅留作仓内实现测试，不再作为公开入口。

- 状态：Accepted（2026-12-19）
- 决策者：架构负责人
- 关联：ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md §3 P1-2、§9.7；AGENTS.md §3
- 取代：无

## Context

`src/index.ts` 宣称 60/60 顶层稳定符号，但 `src/runtimePublic.ts` 有 120 条 `export *`、`adaptersPublic.ts` 53 条、`contracts/public.ts` 46 条，覆盖 core/context/config/plugin/evolution/autonomy/util/observability 等内部模块。TS 的 `export *` 让每个内部新增名字自动进入包公共面，`src.exportClasses` 预算 968 等于全仓所有导出类。文档把 curated 子路径当作“内部模块深路径迁移目标”，但 package `exports` 实际对外发布了它们，没有版本化/实验性标记——对消费者而言就是 API。

`Container` 是字符串 key 的 Service Locator，公开 `get<T>(key: string): T` 是运行时断言，与“构造注入、端口显式”背道而驰。结果是任何内部重命名/拆分都可能破坏外部使用者，维护者被迫保留兼容 re-export，重构速度下降。

## Decision

1. **三层公开面**：
   - **Stable SDK**：`src/index.ts`，少量明确、有版本的稳定符号；只对已验证被宿主使用的消费者契约承担 semver。
   - **Extension SPI**：建议新增 `src/extension.ts`（扩展端口/注册协议，显式稳定、版本化）；`ModelAdapterRegistry` 等真正公开的扩展类型归此层。第三方插件收到的是宿主显式授权的能力，不是内部容器。
   - **Internal**：不进 package `exports`；允许跨小版本变化。稳定入口全部改为显式具名导出。
2. **冻结并退役内部桶**：`runtimePublic.ts`/`adaptersPublic.ts`/`contracts/public.ts` 停止新增 `export *`，写入弃用说明与移除路线；禁止向内部或等价 barrel 新增 `export *`。`src.receipts.ts`、`embed.ts` 等按真实消费者归类。
3. **不新增无期限别名/兼容 shim**：`turnRunner.ts:35–38`、`agent.ts:68`、`composition/runtime.ts:523–524` 等“原路径继续导出”盘点消费者——无消费者按 alpha（0.1.0-alpha.65，从未承诺内部稳定）策略一次清理；有真实消费者的给一次明确 minor 弃用窗口 + 迁移脚本/指南，不无限期保留。
4. **Container 收口**：内部装配路径不再用字符串 key `get()`，改为构造参数/typed module context；`Container` 仅可作为第三方插件可选的、受控的扩展注册表，且需显式 token，不承载内建服务的隐式查找。
5. **api:check 升级**：从“顶层数量 60”升级为按稳定入口的符号/签名快照；新增/删除公开符号需在 PR 中显式 diff/ADR；内部 barrel 不参与承诺，不在稳定入口的类不纳入预算数量。
6. **全程护栏**：从阶段 0 起冻结 `runtimePublic.ts` 新增 wildcard；列出现有公开桶消费者/示例，把 `src/index.ts` top-level 60 与实际使用面对齐。

## Consequences

- 正面：内部可快速演进而不背伪公共 API 兼容义务；公共面可从声明看出；扩展有清晰版本面。
- 代价：需盘点真实消费者（examples/宿主/集成测试）并迁移；alpha 阶段可较快清理，但仍须避免破坏已验证的稳定顶层契约。
- 阶段 5 进展。`api:check` 已按 package.json exports 的 13 个显式源码入口（顶层 `src/index.ts` + 12 个具名子路径）检查导出名、类型与值及可达声明，并独立冻结通配转发。只有顶层 SDK 承诺稳定兼容；保留子路径也有签名快照，任何入口增删或签名变化都需显式更新快照并记录迁移说明。
- [仓内使用情况与迁移顺序](../API_CONSUMERS.md)记录了宿主示例的两批迁移。模型注册先使用 `/adapters` 的具名接口，保留顶层示例适配器，仓内测试夹具继续私有。独立扩展入口仍是提案。
- [委托契约](../../tests/contract/delegationWiring.test.ts)需要在创建内核前签发委托。`/receipts` 在已有的 `DelegationChain` 旁具名导出 `Ed25519AgentIdentity`，宿主可直接构造签发身份，无需为此装配另一份内核配置。顶层 SDK 和包路径不变。2026-12-25 用户明确要求立即删除旧入口，`/adapters` 及其同名导出随整组移除；`/receipts` 的 `Ed25519AgentIdentity` 保留，记录见[已退役入口](../API_CONSUMERS.md#已退役入口)。
- [A2A 契约](../../tests/contract/a2aProtocolContract.test.ts)使用的协议方法、名片验签和名片类型随宿主接入入口 `/embed` 公开，复用原有 `A2aProtocol`、`A2aCardVerifier` 和 `A2aAgentCard` 声明。服务句柄从 `AttestKernel.serveA2a` 推导。旧入口 `/protocols` 的两条 A2A 通配转发改为具名导出。2026-12-25 用户明确要求立即删除旧入口，`/protocols` 及其 A2A 通配转发随整组移除；三项均由 `/embed` 承担，记录见[已退役入口](../API_CONSUMERS.md#已退役入口)。
- 宿主需要跨进程会话租约、工作流对账和检查点恢复。沿用现有子路径，`/embed` 增加 `FileSessionLease`、`WorkflowRunner`、`WorkflowRunnerOptions`、`WorkflowStepBinding`，`/maintenance` 增加 `CheckpointManager`、`CheckpointMeta`、`GitWorkspaceSnapshot`。除文件租约服务外均复用原声明。示例只用两个固定事件演示旧档迁移，无需再公开整套事件工厂。
- 旧静态方法 `AsyncFileLock.reserveCreation` 只委托给实例租约。会话租约与普通异步锁共用 `RenewingFileLock` 续租和释放，前者竞争时立即拒绝，后者保留原有等待与取消策略。2026-12-25 用户明确要求立即删除旧入口，其公开路径随 `/runtime` 移除；调用方按[已退役入口](../API.md#已退役入口alpha66-之后)使用 `/embed` 的 `FileSessionLease` 或 `StoragePort.reserveCreation`。
- 时间：完整退役在阶段 5；阶段 0 只冻结新增并列清单，不立即破坏现有消费者。
