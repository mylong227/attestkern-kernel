# 宿主接入：旧检查点、会话租约与业务幂等

面向把 `@attestkern/kernel` 嵌入自己进程、且**跨重启或跨进程**运行会话的宿主。
本目录是可运行示例，不是可直接照搬的业务实现；仓库内运行前先 `npm run build`
（示例按包名导入构建产物）。每个脚本自建临时目录并在结束时清理，不会修改现有用户数据。

| 脚本 | 演示的契约 | 运行 |
| --- | --- | --- |
| [legacy-checkpoint-migration.mjs](legacy-checkpoint-migration.mjs) | 预览、原样确认、重复确认拒绝、事件与 Git 工作区文件回滚 | `node examples/host-integration/legacy-checkpoint-migration.mjs` |
| [leased-session.mjs](leased-session.mjs) | 两个独立 Node 进程：模型调用期间的执行租约、竞争者立即拒绝、释放后续跑 | `node examples/host-integration/leased-session.mjs` |
| [workflow-business-receipts.mjs](workflow-business-receipts.mjs) | 业务写入与回执同事务；`reconcile`、`retry`、`recover`、取消 | `node examples/host-integration/workflow-business-receipts.mjs` |

## 1. 旧版文件检查点迁移

从 `@attestkern/kernel/maintenance` 导入 `CheckpointManager` 和 `GitWorkspaceSnapshot`。
`CheckpointManager.migrateLegacy(sessionId, label, approved?)` 的返回值和 `approved` 参数类型都是同一入口的 `CheckpointMeta`。

1. 用**原先生成旧检查点的存储位置、工作区根与快照端口**构造 `CheckpointManager`。
   文件快照默认位于 `<workspace>/.attestkern-checkpoints/<session>/<label>.files.json`；
   新存档按存储位置隔离到旧目录下的哈希作用域。宿主自定义 `stateDir` 时，该目录同时用作旧目录与新目录，
   **作用域隔离由宿主负责**；不要为迁移把自定义目录悄悄改成默认目录。
2. 调用 `await manager.migrateLegacy(sessionId, label)` 仅取得**预览**。迁移会先验证索引严格无重复、
   载荷事件数/会话归属、既有摘要（若有）、旧文件快照形状与 `root === workspaceRoot`（解析后）。
   预览只增加 `v1:<sha256>` 的 `eventDigest`，有文件快照时再加 `fileDigest`；不写盘、不改主历史、不删旧文件。
3. 宿主独立核对旧索引、文件归属与业务授权。得到人工/业务批准后，将**同一份预览对象**（逐字段相同）传回
   `migrateLegacy(sessionId, label, approved)`。库只比较确切的元数据，不会验证“宿主批准过”或旧文件来源真伪。
   它不是签名或批准令牌；未经核对的旧文件仍可能被迁移，**不要自动批量确认**。
4. 确认调用在会话执行租约及可用时的存储普通写锁内再次核对。成功时原子复制旧文件到新作用域（如需要）
   并把该 label 的索引升级为预览；其他 label 保留，主历史不动，旧快照和载荷不删除。
   若文件复制后、索引升级前崩溃：目标文件与新内容摘要相同则可重试完成，不同则 `CONFLICT` 且不覆盖。
   对已带 `eventDigest` 的索引再次确认（包括重试）：`CONFLICT`；宿主记录首次成功结果并对账，不能把冲突当成功。
5. 迁移不修改主历史，也不自动回滚。之后用同一个存储位置重开存储，先调用 `preview(sessionId, label)` 核对预计覆盖的文件，由宿主取得用户确认后调用 `rollback(sessionId, label, preview.previewId)`。文件有变化且没有可用的 `previewId` 时应停止。确认在同一进程内有效，默认 5 分钟，重新预览或使用后失效。
   注入了 `snapshotter` 时，旧检查点若带文件快照但索引仍无 `fileDigest`（例如只预览过），回滚拒绝 `CONFLICT`；
   须核对后确认迁移再回滚。旧作用域文件不再满足新路径，所以确认迁移是该文件回滚的前置步骤。
   未注入 `snapshotter` 时回滚只处理事件，不还原文件。
   回滚先核对文件/事件与会话、标签、键绑定以及“不是回到未来”，再持久化回滚日志、
   **尽力**把事件历史截到该点并还原快照文件（需要对应 `WorkspaceSnapshotPort`，或由运行时装配）。
   中途崩溃或部分还原后，用 `CheckpointManager.recover(sessionId)` 或运行时恢复流程补完；不承诺任意外部副作用回滚。

失败分类：非法标识/保留名 `rollback-recovery` → `INVALID_ARGUMENT`；重复/损坏索引或摘要不符 → `STORAGE_CORRUPT`；
预览不存在/缺失 → `NOT_FOUND`；预览后又变、批准不符、另一持有者、待恢复日志、会话在跑、目标文件冲突 → `CONFLICT`；
内存内重复执行 → `SESSION_BUSY`。若持有租约期间失去所有权，提交索引前会拒绝并返回 `CONFLICT`，不会报告迁移成功。

兼容性边界：迁移针对**本仓既有旧文件快照布局**，不解析其他产品/旧业务数据库，不提供跨 OS 文件系统事务，
不发布/删除宿主数据；确认后再次返回新元数据。Git 示例只回滚被追踪文件的既有变更（以及捕获的新增未跟踪文件），
不负责未捕获的忽略文件、外部数据库或系统其他位置；实际文件捕获/还原取决于注入的 `WorkspaceSnapshotPort`。
加密存储可继续使用 `EncryptedStorage` 包住 JSONL/SQLite，用同一口令重开；丢失密钥不是可以安全重试的迁移故障。

## 2. 自定义存储的执行租约

从 `@attestkern/kernel` 导入 `StoragePort`，通过 `reserveCreation(sessionId, onLost?) => Promise<release>` 申请租约。
普通 `withSessionLock` 仅缩短读改写临界区，**不能替代**覆盖模型调用整个执行期的租约。

- 新回合/续跑在读历史和调模型前取得；同一存储作用域的另一个进程持有同名会话时须拒绝
  （内置文件/SQLite 适配器抛 `SESSION_BUSY`），释放后才可执行。进程级内存互斥不跨进程。
- `release()` 须幂等并仅释放自己的持有，在成功、异常、加载失败路径都要调用；
  `onLost` 是租约被接管或失效的通知，内核会取消相应回合（入口/步骤边界检查取消状态）；
  宿主工具和真实 I/O 须观察 `signal` 并停止，不能忽略 onLost 后继续报告成功。
  宿主自己的业务写入也不能依赖内核租约作数据库事务锁；离线迁移在提交前另以 guard 核对。
- 示例把 `@attestkern/kernel/embed` 的 `FileSessionLease` 实例传给 `LeasedStore`，由它提供跨进程租约。
  构造时传入会话 ID 到目标路径的映射。升级时必须沿用原目录和文件名算法，保留原来的大小写及哈希规则。
  传入的路径不含 `.create.lock` 后缀。若新旧进程使用不同的路径，两者可能同时获得同一会话的租约。
  原子 `mkdir` 抢锁、独立心跳续租、租约过期后可接管；它把租约键与实际普通写锁分离，
  后者继续由 `JsonlStorage.withSessionLock` 管理。非内置后端的**持久化与租约必须一起共享**：
  只有进程内 `MemoryStorage` 不能获得跨进程保护；多个节点/容器还须访问同一原子共享锁或宿主系统
  的数据库租约/fencing 服务，单机文件锁不覆盖分布式网络盘。不要把租约设得无穷长：崩溃后其他进程
  只能在过期/释放后接管；也不要后台续租已失主锁。示例串行验证占用/释放，不冒充网络分区或故障注入测试。
- 示例使用的 `FileSessionLease` 会自动续租。`EncryptedStorage` 会转发内层的租约与锁，跨进程保证取决于内层存储。

## 3. 工作流写步骤的幂等回执

从 `@attestkern/kernel/embed` 导入 `WorkflowRunner` 和类型 `WorkflowRunnerOptions`、`WorkflowStepBinding`。
`WorkflowRunner` 的 `persist: true` + `runId`/`resume` 记录调度状态，
但状态文件不等于宿主业务成功回执。`bindStep(step, runId) => WorkflowStepBinding` 让宿主提供执行环境与语义：

- 键：内核给 `execute`/`reconcile` 第三个参数传确定性幂等键，绑定到 run、step、输入摘要；
  同一次运行的重试/恢复同键，新 run 或不同输入不共用键。`recover(sessionId, signal)` **不收幂等键**，
  宿主需用挂起 `sessionId` 查找业务账本中保存的回执；示例以唯一 `session_id` 关联。
- 回执原子性：业务状态与“幂等键 → 已确认回执/会话 id”必须同一数据库事务提交（或等价因果一致存储）。
  提供方先按唯一键查询；如果存在就返回已确认结果。不要先写业务、再单独写回执，否则崩溃空隙仍会重复效果。
  内核只记录/交付回执，不替宿主实现业务事务。示例 SQLite 使用 `BEGIN IMMEDIATE` 保护竞争，并用主键去重；
  真实系统须用该引擎等价的事务/唯一约束（或服务端幂等接口），并明确回执是最初业务结论还是对账投影。
- `reconcile(prompt, signal, key)`：上次可能已开始写入（如 `truncated/aborted/verificationState` 未确认，
  或日志有 `step.start` 无确认终态）。返回已确认 `AgentResult` 时步骤直接采用，不调 `execute`；
  只有能证明该键没有已提交写入时才返回 `'retry'`，允许同键执行一次。不确定/多个冲突结果应抛错交给宿主人工处理。
  返回的 `AgentResult` 仍须完整且非挂起/未保存，否则步骤仍未完成，下次恢复走 `recover`。
  核对期间即使取消也不会在一个迟到 `'retry'` 之后执行。
- `recover(sessionId, signal)`：步骤已挂起 (`interrupted`) 或未保存 (`persisted:false`) 时恢复原会话；
  必须返回**相同 sessionId** 的 `AgentResult`，否则 `CONFLICT`。未绑定 `recover` → `NOT_READY`，不会自动重跑。
  恢复结果应带 `persisted:true` 且非 interrupted；未保存、截断、中止、验证失败或未验证的产出仍不可作为已确认上游结果。
- 写步骤（声明非空 `writes: [relativePath...]`、省略 `tools` 或 `tools` 含写类工具）需要确认输入；
  显式只读工具白名单（如 `tools: []`）且未声明 `writes` 的步骤可跳过。白名单只是调度分类，不替业务鉴权。
  每次恢复写步骤都要用原幂等键核对业务回执与当前产物，即使上次已确认成功。未提供 `reconcile` 时遇到身份不明的写入会 `CONFLICT`。
  若上游结果不完整或不一致，下游写步骤被阻止；恢复输入摘要变化也被拒绝。
- `rollbackOnFailure` 只处理声明写集中的普通文件。绑定可用 `execute(prompt, signal, key, recordWrite)` 的第四个参数，
  在真实写入完成后立即调用 `recordWrite({ path, before, after })`。使用相对路径和写入前后字节的 SHA-256，不存在的文件记为 `null`。
  预检有冲突、缺少写入凭据或用户已编辑时保留现场。文件回滚不处理数据库和 HTTP 操作，业务一致性需要依靠事务回执与对账。
  再次取消/超时仅取消本次信号；宿主回调须观察 `signal` 并自行中止真实 I/O，返回迟到成功不能当作取消后仍可写入的许可。
- 工作流运行日志用于摘要校验、追加与回放，恢复前可先核对所需规格。不要删除运行日志或
  手工造确认行“绕过对账”；跨进程同 run 的调度锁与宿主业务事务/租约是不同层，均须满足。

示例用 `ConfigFactory.build` + 垫片模型演示，不调用外部模型；真实接入应在 `execute/recover` 中运行自己的
Agent（或业务执行器），并保存真实回执引用的结果，不要复制示例的占位文本。
