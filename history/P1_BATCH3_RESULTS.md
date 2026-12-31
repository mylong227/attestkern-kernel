# P1 第三批实施记录 · 会话与恢复

[设计与验收清单](p1/03-session-recovery.md) · [SDK](../docs/API.md) · [四批索引](p1/README.md)

从 `develop` 的 `0ef45808` 开始。宿主先区分用户要查看、继续执行、创建分支还是修改工作区。断线恢复只需要视图。要改变历史或文件时，先展示影响范围，再让用户明确选择。

## 六种操作的实际影响

| 意图 | 宿主调用 | 历史与执行 | 文件、审批与费用 |
|---|---|---|---|
| 查看 | `sessionView(id)` | 返回本次读取的事件、头部、未决操作和恢复状态。不会广播历史或发起工具 | 不产生模型请求。离线读取可能完成遗留恢复事务，见下文 |
| 继续 | `resume(id, prompt)` | 对同一会话追加输入并运行 | 可能执行工具，按当前策略、审批和预算处理 |
| 回复已挂起的审批 | `resumeSuspended(id, commands)` | 在原会话消费匹配的请求，继续执行。重复或错误回复失败 | 需要受信宿主持有的请求凭据。改参数仍须按新调用检查 |
| 回到过去对话 | `forkPoints(id)`、`forkAt(id, point)` | 只创建独立会话，保存所选前缀和来源。父历史不变 | 不写工作文件，不启动模型或工具，不继承原审批和验证结论 |
| 只恢复文件 | `previewFiles`、`restoreFiles` | 保留已有事件并追加恢复和证据失效记录，不回卷运行中会话 | 只改已确认且可证明的路径。拒绝正在运行或有待恢复事务的会话 |
| 联合回滚 | `previewRollback`、`rollback` | 宿主操作须取得会话执行租约。回合内工具沿用原回卷路径，同步活动记录器和存档 | 内置适配器成功返回的 `restored` 标明范围，`events-and-files` 表示一并处理文件，`events-only` 仅回退历史。旧适配器可能不提供此字段。已发生的费用和外部动作不撤销 |

`kernel.agent.eventsOf` 是受信读取入口。`replay` 会重播事件，不适合作为某一个页面的重连命令。普通展示使用 `sessionView`，仍需宿主控制谁能访问该会话。`recovery` 为 `none` 时本次读取未处理遗留事务，`completed` 表示已处理，`deferred` 表示恢复尚未完成，应保留现场并排查冲突。

## R11 · 只恢复指定文件

`previewFiles(id, label, paths)` 返回操作模式、当前和目标长度、历史关系、覆盖范围、动作与忽略项。`partial` 只说明快照可核对一部分工作区，不能推断所有文件都可恢复。`unavailable`、冲突、跳过项和缺失确认不能作为写入依据。

```ts
const paths = ['src/a.ts'];
const preview = await kernel.previewFiles(sessionId, label, paths);
// 将 preview.entries、ignored、history 和覆盖范围展示给用户。
if (preview.previewId && await confirmInHost(preview)) {
  await kernel.restoreFiles(sessionId, label, { paths, previewId: preview.previewId });
}
```

`confirmInHost` 由宿主提供。预览只在原范围内有效。会话、模式、标签、历史头、文件路径集合、文件内容或 Git 暂存区发生变化时重新预览。预览和提交要核对历史的组织归属。会话执行、验证或恢复未结束时，不允许宿主并发回卷。审批拒绝时不能写入。模型侧的 `rollback` 工具只传标签，额外参数不能提供宿主确认。联合回滚也要单独预览，调用 `kernel.rollback(sessionId, label, preview.previewId)`。

- A 由工具修改，B 随后由用户编辑。原来覆盖两者的确认失效，两者都保持原样。重新仅选 A 并核对后恢复 A，B 保持用户版本。
- [检查点管理器](../src/kernel/adapters/storage/checkpointManager.ts)核对范围和归属。[恢复日志](../src/kernel/adapters/storage/checkpointRollbackJournal.ts)在写入前保存配对前后像。仅文件操作使用 v3 和 `mode: 'files'`，联合操作使用 v2。恢复前重新核对历史、工作区与目标内容，遇到第三种内容时保留日志供处理。
- 日志仍为 `prepared` 时补偿到原状态。`committed` 时完成已提交状态及必要的回卷通知。恢复遗留日志前同样校验前后两份历史的组织归属。只恢复文件会记录反向写入和过期的审查、验证证据，原有审计事件保留。重新执行验证并审查最新文件后才能交付。
- Git 读取差异时禁用 `diff.autoRefreshIndex`，防止预览自己刷新索引。用户实际改过索引时继续拒绝旧确认。

## R16 · 重连的时序和兼容约定

| 断线位置 | 重连看到的内容 | 检查结果 |
|---|---|---|
| 输入已记入，工具未派发 | 原用户输入 | 重读不增加模型和工具次数 |
| 工具已派发，尚未得到结果 | 一个 `in-flight` 或待核对的 `unresolved` 引用 | 先由批次登记活动调用，再按调用号和副作用日志去重。实际调用与结果由执行链配对，读取不补造调用 |
| 等待审批 | `waiting`、请求号和可用的工具名 | 两个回复只有一个成功。普通视图不带 `resumeToken` 和续跑现场 |
| 结果已落盘，最后通知丢失 | 每个观察者独立读取同一个终态 | 已完成项从待办移除，另一连接不收到额外历史广播 |

**复现的回卷反例**　旧历史到 12，回退到 8，新历史续写 9、10、11。旧游标 10 只按数字补发会漏新 9、10。旧游标 12 甚至没有更大的新序号。数字游标本身无法证明已读的前缀仍然有效。

1. 新客户端请求 `GET /api/sessions/:id/events?view=snapshot`。服务端先授权和注册有界订阅，再取本次视图。`event: snapshot` 带 `replace: true`。清空该会话旧视图，把快照整体安装一次，再消费实时帧。无序号的旧事件也可由快照展示。
2. 上例中无论游标为 10 或 12，客户端先得到原 1 至 8 和新 9 至 11，再读取新 12。回卷标记已淘汰、重新打开 JSONL 后也按新前缀重建。
3. 回卷、缓冲溢出、不连续的直播序号、损坏的历史或恢复未完成时，收到 `event: resync` 后停止并重新读取。不要调用 `resume` 重试工具。临时 `question` 通知不推进数字游标。短暂增量字符不保证可回放。断开 SSE 只销毁此订阅和心跳。
4. 旧客户端初次连接未带游标时只收到逐条事件。带游标重连时先收到替换快照，兼容模式保留 `Last-Event-ID` 和 `?from=` 的数字帧。旧客户端如果忽略替换帧，单靠数字游标仍无法区分两段同序号的历史。应升级至快照模式，参考[示例客户端](../examples/web/public/app.js)。

嵌入式工作台优先读 `agent.sessionView`。独立服务以存档为准。可选的 `StoragePort.historyToken` 用于证明同一进程内的缓存与当前存档属于同一版，内置内存存储每次写入都会更新该标记。独立服务在读快照和后续发送帧时都会核对标记。即便是正常追加，标记改变也会要求重连。没有变更标记的外部存储若绕开当前宿主直接改写，需要主动通知 `hub.historyChanged(id)`，否则已连接的观察者无法立即感知。自定义存储没有此能力时，若需要观察尚未落盘的历史，应提供权威 `sessionView`。启动直播前要核对视图与所有事件的会话编号。

当待发送快照超过 8 MiB 的连接缓冲上限时，返回 `resync` 且 `reason: 'snapshot-too-large'`、`retryable: false`。示例关闭直播并读取 `/state`，仍在执行时每 2 秒重查一次，最多 30 次。超时需重新核对任务状态，不会自动重发任务。页面用 `active` 判断执行状态，避免漏掉末条回复后一直停在运行中。

## R19 · 分支与插话

```ts
const points = await kernel.forkPoints(sessionId);
const point = points[0]; // 示例选第一个可用回合
if (point) {
  const branch = await kernel.forkAt(sessionId, point);
  // 向用户展示 branch.sourceSessionId、point、workspace、inherited、excluded。
  // 用户决定继续后，再调用 kernel.resume(branch.sessionId, prompt)。
}
```

[分支选择](../src/kernel/core/session/sessionFork.ts)核对 `seq`、`eventId` 和 `prefixDigest`。源变化、切在工具调用和结果之间、仍有待处理审批时不能自动换到另一个位置。新回合用 `turn_verification` 记录 `phase: returned` 和 `stopReason: converged`。只有助手文本或只写 `returned` 而缺少停止原因的旧存档无法证明收敛，不提供该位置。需要会话锁和原子追加能力的存储。原 `fork(id, prompt)` 仍会启动执行。

[分支边界检查](../tests/unit/sessionRecoveryBoundaries.test.ts)允许序号从 0 开始，遇到负序号按历史损坏拒绝读取。回合结束序号已达 `Number.MAX_SAFE_INTEGER` 时，无法再追加一条精确编号的来源记录，因此不把该回合列为分叉点。

返回的 `budgetOwner` 指向根会话。父子及嵌套分支共享当前的验证次数上限，分别持有各自的执行尝试与结论。预占、结算与对账都以当前账本为准。

新分支保留对话约束与工具配对，记录来源，父级审批、效果、旧签证和压缩派生证据不能作为新的执行权。`workspace` 可为 `same`、`different` 或 `unknown`。即使版本相同也要重新核验交付结论。`history_fork_` 是内部会话编号前缀，不能用于普通 `runTask`。分支不会创建物理工作区，继续时按当前工作区处理。

```ts
const turnId = kernel.activeTurnId(sessionId);
if (turnId) {
  const receipt = kernel.steer(sessionId, { turnId, messageId, text: '请先保留原始文件' });
  const outcome = await receipt.completion;
  // applied 带 eventId 和 seq。unknown 要读取存档核对，不能盲目重发。
}
```

[插话队列](../src/kernel/core/steering/steeringQueue.ts)每个会话最多待处理 64 条，每回合最多接受 64 个不同的消息号，已消费的编号在回合结束前仍保留去重记录。`queued` 只表示排入当前进程。相同回合、同一消息号和相同内容复用收据，改内容重用编号会拒绝。同文本不同编号分别消费。步骤边界按队列顺序记录，已发出的工具不改参数。`full`、`rejected`、`ended` 和 `cancelled` 都不表示已应用。未持久化的队列在进程退出后不能恢复，宿主按事件中的回合号和消息号核对。

## 第四批接入边界

| 入口 | 读取或重订阅 | 继续、审批与取消 | 按锚点分叉、文件恢复、插话收据 |
|---|---|---|---|
| SDK | `sessionView` 读取，宿主自行订阅事件 | `resume`、`resumeSuspended`、`cancel` | 本批提供 |
| Workbench | HTTP 状态与 SSE 快照 | `answers` 只答工作台提问。关闭连接只取消订阅 | 未新增这些命令 |
| ACP | `session/load` 读取本会话，优先使用公开视图 | 沿用会话生命周期和 prompt 语义 | 未映射新命令 |
| A2A | 沿用租户范围内的任务查询 | 沿用任务服务的发送、回复与取消 | 未映射新命令 |

## 验收证据

| 编号 | 可重复检查 |
|---|---|
| R11-1、R11-2 | [文件恢复](../tests/unit/checkpointSelectiveRestore.test.ts)及[宿主调用](../tests/contract/sessionContinuity.test.ts)核对历史、文件字节、过期确认、策略拒绝、模式和标签替换、真实暂存区变化 |
| R11-3、R11-4 | [恢复中断](../tests/unit/checkpointSelectiveRestore.test.ts)分别在首文件写入、存档写入、提交后活动回卷前注入失败。两次重新打开存储核对结果。过晚、分歧、写入范围丢失均拒绝 |
| R16-1 至 R16-4 | [会话连续性](../tests/contract/sessionContinuity.test.ts)控制模型与工具的完成点，核对执行次数、待办、双回复和最终事件 |
| R16-5 | [工作台重连](../tests/contract/workbenchRecovery.test.ts)通过本机 HTTP/SSE 核对旧游标、缓存淘汰、旧格式、断线、直播回卷、加载失败与溢出 |
| R19-1 至 R19-3 | [会话连续性](../tests/contract/sessionContinuity.test.ts)和[边界反例](../tests/unit/sessionRecoveryBoundaries.test.ts)核对锚点失效、压缩、重新打开存储、父子隔离和来源 |
| R19-4、R19-5 | [插话收据](../tests/contract/steeringReceipts.test.ts)核对重复、并发、容量、取消、落盘失败和父子隔离。[审批隔离](../tests/contract/sessionContinuity.test.ts)核对跨会话回复 |

复审后新增了运行中宿主回滚、跨组织读写与日志重放、父子预占隔离、并行批次的待提交工具、关闭副作用日志、切换存档时仍在直播等反例。宿主执行与验证相互排斥。每个分支只可处理属于自身的验证预占。

[加密存档兼容测试](../tests/integration/sessionIntegrity.test.ts)覆盖 JSONL 的重新打开、分叉与续跑。验证记录的密文外壳使用 `system`，解封时校验已认证的原始事件和外层身份。仍支持原后端能够读出的旧同名外壳。已经被下层存储判定为损坏的旧文件不会在本批自动重写。

[示例客户端测试](../tests/unit/workbenchClientRecovery.test.ts)用模拟事件源检查终态恢复、过期响应与超限后的停止条件。真实 HTTP 交互由 `npm.cmd run web:sse:smoke` 验证。

中断测试用故障注入及新存储实例复核。没有模拟机器断电或真实磁盘控制器故障。工作台测试使用本地 HTTP 客户端，不覆盖所有浏览器和反向代理行为。
