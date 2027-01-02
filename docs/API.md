# API

> 对象：把 AttestKernel 嵌进宿主进程、为它造 UI、或对它的执行做离线复核的开发者。
> 13 个显式源码入口（顶层 `src/index.ts` 与 12 个具名子路径/错误兼容入口）的导出与公开声明由签名快照锁定（`npm run api:check`）。
> 只有顶层 SDK 承诺稳定兼容；子路径同样有快照，签名变更需显式评审与迁移说明（见 [BOUNDARY.md](BOUNDARY.md)）；端到端脚本见 [examples/embed.mjs](../examples/embed.mjs)、[examples/headless.mjs](../examples/headless.mjs)。

## 1. 安装与最小示例

```bash
npm i @attestkern/kernel     # Node.js ≥ 22.14（engines 声明）
node examples/embed.mjs       # 一次接入全部能力
node examples/headless.mjs    # 手动挑端口接线
```

仓库内跑示例先 `npm run build`：示例用包名 `@attestkern/kernel` 自引用 `dist/`。

### 1.1 通过 `AttestKernel.create` 接入

#### 日常任务

应用只导入 `AttestKernel`。下例会在同一实例内续接，关闭后默认内存历史随实例释放。旧包可使用下方的完整宿主配置。

```js
import { AttestKernel } from '@attestkern/kernel';

const kernel = await AttestKernel.create('mock');
try {
  const first = await kernel.runTask('你好');
  const next = await kernel.resume(first.sessionId, '请继续');
  console.log(next.finalText);
} finally {
  await kernel.close();
}
```

`create('mock')` 用模拟模型检查接线。`create('deepseek')` 从环境读取 `DEEPSEEK_API_KEY`，缺失时报 `NOT_CONFIGURED`。`create('ollama:qwen3:8b')` 需要本机已有可用服务和模型。只有实际请求才能确认连通性。第二个参数为可选的任务配置。工作区默认是当前目录，未知选项会报 `CONFIG_ERROR`。

| 操作 | 用法和边界 |
| --- | --- |
| `runTask(text, { sessionId, images, files, signal })` | 第二个参数可省略。不传编号则自动生成，从结果取 `sessionId`。用已有编号新建会报 `CONFLICT` |
| `resume(id, text, { images, files, signal })` | 第三个参数可省略。新入口要求有历史，找不到会报 `NOT_FOUND`，同一会话正忙会报 `SESSION_BUSY` |
| `resume(id, { afterSeq, limit })` | 只读已提交事件页，不执行新回合。首次传 `afterSeq: 0`，后续带上返回的 `nextSeq`。可选的 `limit` 为 1 至 128，默认 128 |
| `resumeSuspended(id, commands)` | 仅收到 `interrupted` 和 `pendingRequests` 后提交对应决策。空列表、请求不匹配、决策不完整、挂起审批已过期（`expiresAtMs` 逾期）或授权策略已变化会报 `RESUME_INVALID`，此时应作为新动作重新审批 |
| `cancel(id, { reason })` | 必须指定非空编号。第二个参数可省略，原因默认为 `user`，还可填 `timeout` 或 `shutdown`。自动编号的任务可在运行前传入 `AbortController.signal`，用 `controller.abort()` 取消 |
| `capabilities()` | 读取状态快照。`readiness.model` 为 `mock` 或 `configured-unprobed`，不会触发收费请求。`modelCapabilities` 按已配置的模型给出能力矩阵行（见「模型路由、费用和长任务」）；宿主直接注入 `ModelPort` 或使用默认演示模型时该字段缺省 |
| `close()` | 在 `finally` 调用。重复调用共享同一个关闭结果，关闭后再执行会报 `NOT_READY` |

#### 会话业务组

任务实例带一个 `session` 组，用来查看历史、分叉、补充要求和两阶段恢复。它随实例交付，生命周期从属于内核，关闭后各操作报 `NOT_READY`。所有操作只接受业务参数：编号、游标、活动回合绑定、加锁与确认失效由内核负责。

| 操作 | 用法和边界 |
| --- | --- |
| `session.view(id)` | 只读快照，含待办与挂起请求，不执行新回合 |
| `session.forkPoints(id)` | 已提交的完整回合位置，可作为 `fork` 的 `at` |
| `session.fork(id, { at })` | 在指定分叉点只创建历史分支，返回新会话编号；后续执行须单独 `resume`。结构合法但不存在的分叉点报 `CONFLICT` |
| `session.fork(id, prompt, { files, images })` | 从会话末尾分叉并用提示词执行一个回合，返回与 `runTask` 相同的只读结果 |
| `session.classify(id, text)` | 预判一条补充要求是否与当前话题相关；只判定，不提交 |
| `session.steer(id, text, { files, images })` | 实际发送补充要求，自动绑定当前活动回合，在步边界注入；没有活动回合报 `CONFLICT` |
| `session.preview(id, { label?, paths? })` | 两阶段恢复的第一阶段，只读预览。给 `paths` 预览所选文件的恢复并要求 `label`；否则预览整段回滚。没有检查点报 `NOT_FOUND`，不伪造可恢复项 |
| `session.restore(id, { label, previewId, paths? })` | 第二阶段，按预览返回的 `previewId` 确认。仍须经原授权门禁，预览过期或现场变化会被拒绝；模型不能代替宿主确认 |

#### 用任务结果决定下一步

任务实例的 `runTask`、文本续跑和审批恢复都返回同一种只读结果。先查看 `status`，再查看有序的 `reasons`。下面按优先级从高到低排列，多个条件同时出现时仍保留次要原因。

| status | 宿主动作 |
| --- | --- |
| `needs_reconciliation` | 保存 `pendingEffects` 的调用编号和摘要，向原执行方核实。禁止自动重发 |
| `waiting` | 查看 `pendingRequests`。确认已保存后，由受信宿主保管 `requestId` 和 `resumeToken`，一次提交全部决定。旧令牌、策略失效或重复提交会被拒绝 |
| `cancelled` | 展示取消原因，保留已执行部分。取消不回滚文件或外部操作 |
| `failed` | 查看 `error.code`、`error.nextAction` 和 `reasons`。保存失败、强制签证未确认、预算耗尽或必要验证失败时，即使有文本也不能当成成功 |
| `completed` | 展示答案。工程结果还要单独检查 `deliverable` |

普通问答返回 `deliverable: null`。工程任务只有在本轮工作树版本、验证计划、检查和审查证据一致，且保存和必要审计均通过时才可能为 `true`。模拟模型不能取得真实交付资格。它只说明出结果时核对的版本，后续修改必须重新验证。开启强制审计还须等待 `close()` 成功。

`persistence` 表示选定后端的提交结论，取 `committed`、`failed`、`unknown`。`usage.tokens` 为本轮内核记账值，缺失为 `null`。默认序列化不带全量历史、工具参数、审批目标、恢复令牌和底层异常链。任务结果的兼容字段 `events` 只保留冻结的事件元数据。需要原始受控事件的既有宿主继续使用完整实例。

创建失败、参数错误、会话占用、关闭后执行及进入回合前的取消会拒绝调用。捕获后直接读取 `code`、`message`、`retryable`、`nextAction` 和已知的 `sessionId`。保留的 `cause` 只供本地诊断，不应转发给客户端。进入回合后发生取消或执行错误时，结果保留本次保存结论及待对账项。旧实例仍按 `cancel(reason, sessionId)` 调用。

#### 断线时补读事件

在原实例或连接到相同存储范围的新实例上调用。传入最后已处理的提交序号，先消费整页再保存游标。每次调用只读取当时的存档，未提交事件不会回放。无可读记录时返回 `NOT_FOUND`。旧存档中缺少序号的记录不参与游标分页。

```js
const page = await kernel.resume(sessionId, { afterSeq: savedSeq });
for (const event of page.events) await display(event);
await saveCursor(sessionId, page.nextSeq);
```

`page.hasMore` 为真时继续取下一页。分页的 `source` 为 `committed`。`onEvent` 中 `live` 表示现场事件，`transient` 表示临时文本或流重置，两者都不能推进持久化游标。已显示的现场事件可按会话和序号与回放去重。

#### 保存会话并在下次启动续接

```js
import { AttestKernel } from '@attestkern/kernel';

const open = () => AttestKernel.create({ storage: 'sqlite' });
const first = await open();
const result = await first.runTask('你好').finally(() => first.close());
if (result.status === 'completed') {
  const next = await open();
  try {
    console.log((await next.resume(result.sessionId, '继续')).finalText);
  } finally {
    await next.close();
  }
}
```

实际应用需要在进程外保存会话编号和存储选择。`memory` 只保存在实例内，`jsonl` 写入事件文件，`sqlite` 写入 `events.db`。用户级 `sessions` 目录由 `ATTESTKERN_HOME` 或默认用户目录决定，子目录名取工作区真实路径与租户标识的组合摘要。必须使用相同用户目录、工作区、租户和后端才能续接。更换后端不会自动迁移数据。显式持久化打开失败会拒绝创建。执行后的 `persisted` 表示本次向所选后端提交成功，内存提交不保证重启恢复。为 `false` 时检查 `persistenceError`。

#### 任务选项与兼容边界

字符串模型使用第二个参数。对象写法包含字符串 `storage`、`onEvent`、`onApproval`、`policy`、`features` 或 `integrations` 中至少一项时返回同一组任务操作，省略 `model` 使用模拟模型。只含旧字段的对象仍返回完整实例。旧 `config`、`approvals` 等字段不可与任务选项混用。旧 `riskAcknowledgement` 在任务入口被拒绝，报错指向受限执行：用 `onApproval` 明确授权，用 `policy.minimumIsolation` 声明隔离底线。

| 选项 | 行为 |
| --- | --- |
| `workspaceRoot`、`maxSteps` | 工作区应由宿主确定。步数沿用旧含义，包括 0。顶层与 `policy.maxSteps` 不可同时设置 |
| `onEvent(event)` | 收到 `sessionId`、`type` 和可用的 `seq`。`text_delta` 按完整行打码后投递，末行随助手消息送达。`assistant.text` 是打码后的完整正文，显示时替换临时文本，`stream_reset` 表示丢弃临时文本。通知不传原始载荷、工具参数、推理和审批令牌 |
| `onApproval(request)` | 可信宿主读取本次请求的副本，返回 `'allow'`、`'deny'` 或 `'suspend'`，支持异步。缺省拒绝。异常、非法返回值以及无法绑定调用编号的挂起均拒绝。策略与沙箱继续生效 |
| `policy` | `maxSteps`、`turnTokenBudget`、正数 `costBudgetUsd`、`minimumIsolation` 复用原限额及隔离配置。`approvalSuspend` 控制现有审批等待超时后是否挂起，未设置时沿用启动配置。`requireAudit: true` 启用持久签名回执和执行证书，关闭时无法确认则抛错，不能在 close 时取消强制要求 |
| `features` | `receipts` 可用布尔值或 `{ persist, certificates }`。回执落盘与会话落盘独立。`longTermMemory: true` 开启已有工作区长期记忆持久化。`selfVerify` 取原验证策略。`workbench`、`mcpServe` 仅在明确启用时启动监听。`telemetry` 用 `true` 落到工作区默认目录，或 `{ dir, path }` 指定位置；外部投递器改放 `integrations.telemetry`，两者互斥。`mcp` 是 MCP 客户端的显式开关（`true` 或 `{ timeoutMs, allowedServers }`），必须与 `integrations.mcpServers` 同时提供：只给服务器或只开开关都会拒绝创建 |
| `integrations` | 已有模型或存储端口分别放入 `model`、`storage`，不得同时指定快捷值。`providerPresets`、`extraTools`、`mcpServers` 复用原声明。`authZenPolicy` 只允许 `decisionPort`、`expectedPolicyHash` 和可选组织绑定，不能指定只观察模式或放宽故障处置。宿主注入的存储由宿主关停。`sandbox` 接宿主自有隔离后端，实际隔离不达 `policy.minimumIsolation` 时按原组合约束拒绝。`telemetry` 接宿主管理的遥测端口（`record`、`read`、`verify`），内核不代为关停 |

`onEvent` 按发生顺序调用。异步处理的完成顺序由应用负责，内核不等业务回调结束。超过 128 个未完成通知时丢弃后续通知并记录告警，单行增量超过 16,384 个字符整体隐藏。进度只适用于展示，强制审计应使用回执。挂起后按 `pendingRequests` 逐项准备 `{ requestId, resumeToken, action }`，由可信宿主调用 `resumeSuspended`，不能把令牌发给模型。每个挂起项携带统一审批摘要 `summary`（工具名、脱敏目标、意图类别、效应类与独立维度轴：只读 / 联网 / 落盘 / 改状态，附一句话陈述）与恢复有效期 `expiresAtMs`——宿主只读展示，不接触可修改的内部执行上下文；有效期默认 24h，可用配置 `approvalResumeTtlMs` 调整（`<= 0` 不设有效期），逾期决定一律拒绝并要求重新审批。

服务端必须从已认证身份选择独立工作区，再传入 `integrations.tenantId`。只传租户名未指定工作区会被拒绝。租户标识仅对内核托管的会话存储分区。不能用它隔离同一目录内的源文件、回执、长期记忆或外部存储。不要把未受信的请求体直接传给 `create`。

#### 已有宿主与自定义配置

```js
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryStorage, MockModel, AttestKernel, PolicySandbox } from '@attestkern/kernel';

const workspaceRoot = await mkdtemp(join(tmpdir(), 'attestkern-embed-example-'));
const kernel = await AttestKernel.create({
  workspaceRoot,
  model: new MockModel(),            // 生产换 OpenAiCompatibleModel / AnthropicModel / 自实现 ModelPort
  storage: new MemoryStorage(),      // 生产换 JsonlStorage(dir) 或自实现 StoragePort
  sandbox: new PolicySandbox({ workspaceRoot, allowCommands: false }),
  // 省略 approvals 时采用 DenyApproval。生产隔离要求见运维手册。
  receipts: { persist: true },       // 回执链落盘（<workspace>/.attestkern/receipts）
});

try {
  const result = await kernel.runTask('用一句话介绍自己');
  await kernel.receipts?.flush();
  console.log(result.finalText, kernel.capabilities().receipts?.count ?? 0); // 文本 + 已入链回执数
} finally {
  await kernel.close(); // 幂等：取消在跑回合 → 有界 drain → 关 MCP/工作台 → 落完回执
}
```

仓库内的[嵌入示例](../examples/embed.mjs)展示了如何限制步数。`create` 还可按配置装配工作台、MCP、
遥测和执行证书，并代理 `runTask`、`resume`、`fork` 和 `cancel`。

`runTask` 新建时遇到已有会话会报 `CONFLICT`，续跑请用 `resume(id, prompt)`。
`persisted === false` 时不签发证书。已保存但签发失败时，结果含 `certificateError`。
自动签证经本地信任材料核验并持久化后，结果含 `certificateIssued: true`，交付报告显示
`certificate: "issued"`。未提供本地可核验证据时保持 `not-evaluated`，签发错误显示 `error`。
强制留证的宿主应同时核对本轮证书和关闭结果。首次 `close({ requireAudit: true, timeoutMs })`
指定强制审计及总时限（毫秒，默认 10000），未配置持久化签名回执和签证、必要出口失败或超时均拒绝。
`drainTimeoutMs` 仅约束回合收尾。`shutdownReport()` 返回各出口状态与 `auditConfirmed`，
超时或未确认不能证明外部操作已终止。重复关闭沿用首次 Promise 和策略。
示例 `CiHost.run` 可传 `requireAudit` 及覆盖运行与关闭的 `timeoutMs`，关闭完成前不发布最终通过。

自定义 `StoragePort.withSessionLock` 必须允许当前调用链在回调内重入同会话读写和回滚操作。
其他调用者排队，回调结束或抛错后撤销重入资格。内置内存存储按会话排队，SQLite 的库锁只覆盖实际 SQL。
升级时应先停止使用旧锁协议的进程，避免两个版本同时写同一数据库。

#### 会话恢复、重连与分叉

- `await kernel.sessionView(id)` 返回 `events`、`head`、`pending`、`recovery`。读取不会发起模型或工具调用。若要完成先前中断的回滚，读取可能写回文件和历史。`deferred` 表示需要处置遗留事务。
- `await kernel.previewFiles(id, label, paths)` 返回逐文件动作、忽略项和可用时的一次性 `previewId`。用户核对后调用 `await kernel.restoreFiles(id, label, { paths, previewId })`。联合回滚另用 `previewRollback(id, label)` 和 `rollback(id, label, previewId)`。预览和执行按同一会话、标签与操作范围匹配。
- `await kernel.forkPoints(id)` 列出可用回合边界。把选中的完整对象传给 `await kernel.forkAt(id, point)`，用返回的 `sessionId` 单独 `resume`。原 `fork(id, prompt)` 仍会发起执行。
- `turn_verification` 的 v1 载荷新增可选字段 `stopReason`。有实际事件的正常收敛回合也会记录边界。`converged` 只说明该回合已收敛，交付结论仍须核对验证和审查记录。读取旧记录时不能用 `phase: returned` 推断收敛。
- `kernel.activeTurnId(id)` 取得当前回合编号。`kernel.steer(id, { turnId, messageId, text })` 同步报告接收状态。用 `await receipt.completion` 区分已应用、未消费和写入结果未知。收据只驻留在当前进程。
- 工作台 SSE 使用 `GET /api/sessions/:id/events?view=snapshot`。收到带 `replace: true` 的 `snapshot` 时，先整体替换该会话的本地视图，再接收实时事件。回卷后新旧事件可能使用相同的序号。旧客户端使用 `Last-Event-ID` 或 `?from=` 重连时也要处理替换帧。
- 收到 `resync` 时停止消费旧连接并重新读取，避免调用 `resume` 重试工具。若 `reason` 为 `snapshot-too-large` 且 `retryable` 为 `false`，改读 `/state`，见[示例客户端](../examples/web/public/app.js)。
- 独立工作台依靠 `StoragePort.historyToken` 识别存档变化。外部存储未提供标记且绕开宿主写入时，应通知 `hub.historyChanged(id)`。需要读取未落盘事件的宿主应提供权威的 `sessionView`。

#### 协议能力和插件升级

- 按[生成步骤](#重建协议兼容表)可查看 MCP、ACP、A2A、AG-UI 和工作台的支持条件、错误及对应测试。`AttestKernel.create({ mcpServe })` 和 `McpHttpAssembly.create` 可显式注入 `resources`、`prompts`、`completions`。没有对应后端时发现结果不声明能力，调用返回 `-32601`。
- 资源读取返回文本或 base64 字节，缺失时返回 `undefined`。提示可返回字符串或消息列表。成功工具结果可经 `toolContent` 映射为文本、图片、音频与嵌入资源。客户端在单个 POST 声明 SSE 并提供 `_meta.progressToken` 时，工具可用 `context.reportProgress?.(progress, total)` 报告进度。无进度时仍使用 JSON。
- `inputRequired` 与 `prompts.inputRequired` 的重试状态不能跨方法使用。默认拒绝没有签名状态的回答。只为无副作用查询实现 `statelessInputKeys(name)`，仅返回允许的回答键。无状态回答无法决定工具放行。
- 启用插件后可从 `kernel.config.pluginStack` 取得宿主句柄。`previewUpgrade` 只预检，`upgrade` 需要宿主明确批准，`applyProfile` 返回实际启用和未恢复的插件。`loadInstalled` 仅返回本次新装载项，当前名单用 `names()`。旧宿主可能没有升级方法，调用前先检查。
- 由宿主展示预览并取得独立批准。调用 `upgrade` 时传入同一来源、预览的 `digest`、批准到期时间 `expiresAt`（Unix 毫秒）和实际获批的 `approvedPermissions`。不能直接把新增权限当成已批准权限。见[宿主调用示例](../tests/contract/pluginUpgradeHost.test.ts)。
- 重启时先按[升级日志](../src/kernel/plugin/pluginReleaseStore.ts)核对目录、版本和授权。新版健康检查失败时只恢复仍获授权的旧版。遇到证据冲突、无法确认旧实例已停机或旧宿主无法识别权限记录时，保持停用并保留日志。提交后中断只需完成清理，见[恢复用例](../tests/unit/pluginUpgradeRecovery.test.ts)。
- `plugin.only` 限制启动和后续管理操作的目标。`plugin.requireCompatibility` 设为 `true` 时拒绝缺少兼容声明的插件，默认允许旧声明。裸目录和旧信任记录不能授权宿主内导入。插件 RPC 仅在管理器内登记，SDK 句柄不暴露分发入口。

#### 受控验证与异常恢复

`kernel.planVerification(paths)` 只读。由受信宿主确定要检查的仓库相对路径，并检查 `gaps`、命令和目录。执行需要已启用的 `selfVerify`、可包装命令的沙箱和实际审批。宿主独立报告要提供本次运行真实覆盖的仓库相对路径。不接受直接复制计划生成的覆盖报告。

```ts
const paths = ['packages/ui/index.ts', 'packages/service/index.ts']
const plan = kernel.planVerification(paths)
const observed = await kernel.verification.inspectWorkspace()
if (observed.revision && plan.planId && plan.gaps.length === 0) {
  const verification = await kernel.verification.execute(result.sessionId, {
    paths, revision: observed.revision, planId: plan.planId,
  }, signal)
  const report = kernel.deliveryReport({ ...result, verification }, { review: true, verification: true, plan })
  // 在宿主内消费 report.deliverable 与 report.reasons，保留原始 result 供审计。
}
```

- 每项独立审批、分配尝试编号、扣减额度和读回报告。审批后再次核对目录、计划和版本。冷却时间用于限制连续发起的计划。同一计划内每项仍单独计费。上次失败的目标会优先复验，其他项不能代替它。
- `inspectWorkspace()` 的 `scope` 是 `workspace`、`git-manifest` 或 `unavailable`。后者给出 `reason`，例如 `byte-limit`、`file-limit` 和 `manifest-changed`。观测上限为 32 MiB、20,000 个文件，非 Git 遍历深度为 32。忽略文件、依赖安装内容、未保存缓冲区及环境变量没有由此得到完整证明。需要环境核对时，执行请求另传 `environment: { required: true, currentId }`，由受信宿主同步返回当前非秘密环境版本的 64 位小写十六进制摘要。缺失、抛错或中途变化时拒绝通过。
- 新的汇总是 `schemaVersion: 2`、`source: 'host-plan'`。只支持 v1 的消费者遇到其他版本必须拒绝或转人工处理。按项的 `host-check` 只在完整汇总内有效。严格报告核对审查与验证的版本和路径摘要，仍须检查持久化、签证及其他阻断原因。摘要用于检查一致性，不替代证书，不能接受不受信任方自行拼接的结果。
- `kernel.verification.pending(sessionId, actor?)` 读取原预占。主会话默认以自己为执行者，额外检查和候选执行分别用会话编号追加 `:checklist` 和 `:candidate`。子代理使用自己的编号。核对原运行已结束后，调用 `kernel.verification.reconcile(sessionId, { actor, run, attemptId, targetId, disposition })`。结论限于 `not-dispatched`、`confirmed-failed`、`ended-unverified`。对账不退额度、不制造通过、不解除先前失败。没有可信结论时保留原记录，不能因超时直接重发。旧记录缺少原编号时不要猜测或填补编号。
- 替换整套 `tools` 或提供扩展时，即使工具与内置只读工具同名也需要独立观测。宿主沙箱可实现 `observeExtensionWrites`，调用前限定候选路径，调用后返回本次实际写入的路径和前后内容摘要，文件不存在用 `null` 表示。后端须能区分外部并发改动。观测失败、遗漏、越界或与磁盘不符会使本回合审查范围失效。扩展自报的 `writtenPaths` 只能辅助比对。
- 过程奖励新样本的 `scope` 区分 `command` 与 `verified-paths`，缺字段的旧记录保留原义。命令完成、完整路径验证和最终业务交付是三个不同结论。

**读取与回退**　`deliveryReport` 的外层版本仍是 1。内层验证摘要的版本单独判断。传入可信的原始 `plan` 会自动要求验证，核对计划编号、项数、命令、目录和覆盖范围。若只传 `verification: true`，读取端只能检查结果自身的一致性，无法知道宿主另有几个待验目录。取回旧记录后应使用当时独立保存的计划。使用当前计划时，变更了要求就必须重新验证。

| 产生结果的一方 | 接收方和要求 | 宿主处理 |
| --- | --- | --- |
| 已发布的 `@attestkern/kernel@0.1.0-alpha.66` | 只提供 `verificationState`，无结构化摘要和 `deliveryReport` | 保留原始字节。新版要求验证时拒绝，不能把普通回答转换成已验证交付 |
| 历史实现 `b402a482` 的单项 v1 | 已确认支持 1 或 2 的读取端 | 单项仍须符合当时的证据要求。新增第二项目标后须重新执行 |
| 当前多目录汇总 v2 | 已确认支持 2 的读取端 | 整份校验和分发。禁止截取 `host-check` 独立交付 |
| 未知接收方、未识别版本或 v2 发给 v1 | 不能证明可读 | 分发前拒绝，保留原件，交给支持原版本的读取端 |

宿主应从自己的部署登记表取得读取版本，调用 `kernel.verification.forReader(verification, readerVersion)` 后才发送返回值。版本为空、未来版本、局部报告或不完整的成功证据抛出 `NOT_SUPPORTED`。这个函数不会查询远端，也不会拦截宿主自行序列化的对象。通过分发检查只代表该读取端能解释结果，仍须检查交付报告。先升级读取端和宿主分发入口，再启用多目录计划。回退时停止生产 v2，保留原始签证及计划，旧读取端只接收经确认可读的单项。

#### 工具执行中断后的处理

`AttestKernel.create` 默认开启 `effectJournal`。自行装配运行时时要显式开启，并让恢复进程使用原工作区和同一份日志。工具参数流尚未完成时不会派发。原生写操作一旦派发，异常或结果无法确认时保留待核对记录，禁止再用 JavaScript 自动执行一次。已投递增量后，不允许路由器再次输出另一条流。只有可撤回预览明确允许重试时，重试层才能重置预览。

1. 遇到 `pendingRequests` 时先通过 `resumeSuspended` 处理已知挂起请求，禁止把它当作不明执行手工补报。经过令牌和参数校验后，接续调用仍需正常审批。其他中断先看 `result.pendingEffects` 或调用 `kernel.agent.pendingEffects(sessionId)`。同一调用已有完整事件对时复用原记录。换编号重发相同的未决副作用也会被阻止。收到 `CONFLICT` 时保留会话。
2. 用 `kernel.agent.effectStatus(sessionId, callId)` 区分 `pending`、`unknown`、`succeeded` 和 `failed`。向原执行器核对原调用。不能证实终态时保留待核对状态，不能仅凭超时再次执行。
3. 确认会话已停止执行后，可信宿主将待核对项返回的 `callId`、`digest` 与原执行器证实的 `outcome` 一起传给 `await kernel.agent.reconcileEffect(sessionId, { callId, digest, outcome })`。补报和执行使用同一会话锁，共享存储的其他内核也要遵守这把锁。只接受 `succeeded` 或 `failed`。活动会话、重复报送或摘要不符会拒绝。该操作只追加执行终态，不重写原失败事件，也不生成缺失的工具输出。
4. 之后有意再次执行相同动作时，使用新调用编号并重新审批。停用日志后无法保证跨编号、跨进程去重。旧日志缺少参数摘要时，对相同工具的未决操作保守阻断。回退旧运行时前应先核对全部未决条目。

#### 模型路由、费用和长任务

- 使用 `modelRouter.entries` 或显式备用端口 `fallbackModel` 时，按实际部署为每个条目或端口设置 `capabilities`。合法项为 `tools`、`images`、`files`、`json-object`、`json-schema`。发送工具清单或历史工具消息都要求 `tools`。省略列表表示未知，空列表表示不支持这些能力。普通纯文本仍可使用未声明能力的条目。流式要求由适配器实际接口确认。变更模型或部署后重新核对声明，路由不会隐式发起付费探测。若已知窗口，设置 `maxContextTokens`。未设置时没有该部署的长度保证。
- 能力矩阵：`capabilities().modelCapabilities` 每行是一个模型版本（`key`：适配器承载协议、端点类型、提供商、模型版本），`cells` 按 `text`、`streaming`、`tools`、`multiTool`、`jsonObject`、`jsonSchema`、`images`、`files`、`cacheRead`、`cacheWrite`、`usage`、`cancellation`、`maxContext` 十三轴各给 `status`。状态只有五种：路由条目声明记 `declared`；本仓受控测试通过记 `controlled-pass` 并带 `evidence.test` / `evidence.at`；真实端点验证通过记 `real-verified`；编解码器承载不了或已证实不支持记 `unsupported` 并带 `note`；其余 `unknown`。同一协议的其它模型不会互相填补证据，`unknown` 也不阻断派发。
- 经 `AttestKernel.create('厂商:模型')`、`modelRouter` 条目构造的内置适配器都带派发前门禁：请求需要的轴若对该模型已知 `unsupported`，在发出请求前以 `NOT_SUPPORTED` 拒绝，文案点名模型、缺哪项和可选修复方式，不预占预算、不计熔断失败。任务入口（`runTask` / `resume`）在入场处做同样的检查：所有候选都已知不支持时直接拒绝，`TaskError.nextAction` 为 `check_configuration`。宿主直接注入的 `ModelPort` 没有可识别的模型版本，不做这项检查。
- 流式响应在终止标记之后到达的文本、工具分片一律忽略：`[DONE]`、`message_stop`、`response.completed`、带 `finishReason` 的末帧、`done:true` 之后不再投递增量，也不会把迟到的工具调用收成可执行调用；结束原因确定后的帧只接受用量。
- 主模型在输出前遇到 503 或 529 时可调用显式备用端口。按端口的 `name` 配置 `routePricing`，主、备模型共用同一账本。文本或工具参数已交付后，外层不再切换端口或重新压缩请求。
- 硬预算为每次实际调用预占费用，未给输出上限时把预占采用的上限传给底层。配置文件中的 `cost.costBudgetOnExceed` 或 SDK 的 `config.costBudgetOnExceed` 支持原来的 `'fail'`、`'warn'` 和 `{ mode: 'fail', pendingLimit: 256 }`。硬预算默认最多同时保留 256 个在途和未决请求，可设为 1 到 65536 的整数。未决条目不按时间自动释放。重试或切换被预算阻止时，`BudgetExceededError.usage` 保留已知用量，`attempts` 只计已发请求。回合返回 `usd_budget` 或 `cost_envelope` 时，用本地未完成提示交接，无需额外的模型总结请求。
- 可信宿主通过 `const billing = kernel.config.budgetDegrade?.billing` 读取 `billing?.snapshot()`。余额已扣在途和未决预留。按 `pendingUsage` 中的 `attemptId` 向供应方核实，调用 `billing.reconcileUsage(attemptId, usage)`。仅有兜底价时第三个参数必须提供实际美元金额，未核实前阻断后续付费请求。已有可信价格时不能另传金额。仅首次接受真实用量返回 `true`。软预算继续披露未知用量和价格，不阻断派发。账本属于本运行时，进程替换前由宿主核对并留存，重启不会接续原账本。
- 费用可解释：快照带 `priceVersion`（价目表内容版本，改价目即换版本）、`usageByModel`（按模型汇总输入、输出、缓存 token 与费用，`verifiedCostUsd` 只收端点回传用量且命中价目表或经账单核对的费用，估算用量与兜底单价一律记入 `estimatedCostUsd`）与 `attempts`（最近 256 次调用的费用轨迹：`completed` 已完成、`dispatched-incomplete` 已发未收齐、`pending-reconcile` 费用待核、`not-dispatched` 请求未发，每条含尝试标识与价目表版本；无读数的费用记 0 并以 `usageClass: 'unknown'` 标注，不代表免费）。配置费用预算时，任务入口结果 `usage` 附带同样的 `byModel` / `priceVersion` / `attempts` 读数，缺实测用量或兜底单价的部分只能当参考。
- 压缩后保留原始用户文本、角色和先后顺序。重建摘要按助手历史呈现，不授予权限。审批、预算、当前策略按本次请求重新检查。自然语言“只改 A”要配合真实的路径策略或审批。窗口不足先移除可选摘要，仍放不下则以 `BUDGET_EXCEEDED` 停止，不能依靠截断授权或拆散工具对继续。

#### 子任务交接与父级验收

普通子代理和 SDK 的隔离工作流都可以交接候选。隔离工作流有改动时返回 `requires-verification` 和任务编号，活动回合不写父工作区。等待父回合结束并处理挂起审批后，由受信宿主使用原父会话编号调用。

```ts
const child = await kernel.verification.handoff(parentId, leftId)
if (child?.changes.state === 'complete' && child.release === 'released') {
  const report = await kernel.verification.integrate(parentId, {
    tasks: [{ taskId: leftId }, { taskId: rightId, dependsOn: [leftId] }],
    additionalPaths: dependentFiles,
    review: input => reviewer.reviewAppliedPatch(input),
  }, signal)
  if (report.deliverable) await publishResult(report)
}
```

上例中的 `reviewer`、`dependentFiles` 和发布逻辑由宿主提供。按依赖顺序列出任务，用工作区相对路径补充受影响的文件。回调应审查实际应用后的版本，返回完整的 [审查结果](../src/contracts/ports/runtime/completionGate/integrationRequest.ts)，绑定本次 `revision`、`coverageId` 和 `patchId`。布尔值无法证明完成审查。运行前启用父级验证计划及结构化结果采集。集成按路径重新审批并从父级验证额度扣减。

读取不到交接时返回 `undefined`。无效输入、版本冲突、重复提交或能力未配置等情况可能抛出 `AttestError`。若收到 `applied: true` 且 `deliverable: false`，父文件已变动，检查 `reason`、`verification`、`recovery` 和最新父事件。保存失败时以实际文件和最后一条可信记录为准，禁止自动重放或覆盖工作区。若状态为 `pending`，先查父事件、验证账本和当前文件。`recovery` 指向的原候选补丁只能用于核对或重建，不能当作撤销补丁。冲突后改用新基线时须重新审批。

#### 宿主调度

`await kernel.openRoutines(storePath, options)` 按需装入一个调度器，存储路径由宿主明确指定。调用 `add` 注册，`tick` 执行一轮或 `start` 开始轮询。回调接收当前定义、尝试身份和取消信号。相同定义同一周期的重试沿用幂等键，执行编号每次不同。回调负责用幂等键防止外部副作用重复发生。

`stop()` 停止领取并请求取消，`kernel.close()` 自动收口，结果见 `shutdownReport().steps.routines`。取消信号不证明外部执行已结束。重启后用 `list()` 查看 `reconcileRequired`，核实后用 `reconcile(name, { attemptId, ok, failure }, scope)` 按原尝试结算，失败要给出摘要。不要用旧成功时间覆盖替换后的定义。

### 1.2 手动接线：`ConfigFactory` + `Runtime` + `Agent`

```js
import {
  Agent, ConfigFactory, MemoryStorage, MockModel, PolicySandbox,
  Runtime, SilentEventPort,
} from '@attestkern/kernel';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workspaceRoot = await mkdtemp(join(tmpdir(), 'attestkern-kernel-example-'));
const config = ConfigFactory.build({
  workspaceRoot,
  maxSteps: 4,
  model: new MockModel(),
  storage: new MemoryStorage(),
  events: new SilentEventPort(),
  sandbox: new PolicySandbox({ workspaceRoot, allowCommands: false }),
});
const runtime = await Runtime.createRuntime(config);
try {
  const result = await new Agent(runtime).runTask('用一句话介绍自己');
  console.log(result.finalText);
} finally {
  await runtime.dispose();
}
```

这个例子只启动主循环。手动接线时，工作台、MCP、回执、遥测和执行证书需自行装配。

### 1.3 协议与记忆

`await kernel.serveA2a({ token: 'host-issued-token' })` 显式启动 A2A 1.0 JSON-RPC 服务，
句柄的 `url` 为实际端点；`kernel.close()` 取消任务并释放监听。请求携带
`Authorization: Bearer ...` 和 `A2A-Version: 1.0`，仅接受标准方法。
发现路径 `/.well-known/agent-card.json` 免鉴权（客户端凭卡片得知鉴权方式与端点），
其余方法一律校验 Bearer；自定义卡片通过 `card.value/card.trustedSpki`
验签并复核端点。未声明 streaming/push/extended-card，相关调用返回标准不支持错误。

宿主可从 `@attestkern/kernel/embed` 导入 `A2aProtocol`、`A2aCardVerifier` 和类型 `A2aAgentCard`。
需要标注已启动的服务句柄时，使用 `Awaited<ReturnType<AttestKernel['serveA2a']>>`。

协议任务索引属于监听实例；Agent 会话经 `StoragePort` 落盘。挂起返回
`metadata.pendingRequests`，后续 `SendMessage` 用 `data.resumeCommands` 注入裁决；
恢复失败回滚到挂起现场，`metadata.resumeError` 记录原因。

`memory` 统一使用 `/memories` 前缀，支持首次根目录查询及 `view_range`；
`rename` 仅接受 `old_path/new_path`。`remember.validAt` 指定生效时间，
`recall.asOf/knownAt` 指定有效/认知时点；未提供时点能力的端口拒绝历史查询。

## 2. 语义子路径与顶层公开面

宿主优先使用顶层 SDK。需要特定能力时按第 3 节选用具名子路径。模块配置、可运行的测试和由脚本生成的入口统计见[模块手册](modules/README.md)。
构建会核对 `package.json` 中每个导出目标。入口兼容性与迁移政策见 [ADR-004](adr/ADR-004-public-api-layering.md)。

## 2.2 顶层公开面

仓库中的 `npm run api:check` 按 `package.json#exports` 的全部显式入口（顶层与 12 个具名入口，`./package.json` 除外）从对应 `src/*.ts` 出发，读取 TypeScript 生成的声明，逐个核对签名快照 `scripts/api-golden.json`。`exports` 记录每个入口的导出名称以及能否作为运行时值使用，`declarations` 记录声明和它们引用的项目内类型；同一入口引用两个同名声明时，后一个按发现顺序记录为 `Name#2`，两份声明都受比较。顶层 `src/index.ts` 的 60 个符号仍受上限约束；子路径入口不套用 60 个符号的顶层上限，但新增、删除、改名或签名变化都必须显式更新快照。类型被记录并不意味着它可以直接从包入口导入。检查保留重载顺序、泛型约束、构造器、参数可选性、返回值与公开字段，忽略注释、实现体和私有字段。

签名变化时，检查按入口显示导出差异、声明名和新旧行；快照缺少或多出入口同样报错。按[接口变更记录](CONVERGENCE.md#接口变更记录)列出受影响的调用方，在 `CHANGELOG.md` 写明受影响接口、旧用法和替代用法。经提供方与消费方评审接受后执行 `node scripts/apiSurface.ts --update-golden`，复核快照差异，再执行 `npm run api:check`。声明变化需要人工判断兼容性。此检查不验证运行时行为。

清单来自 `node scripts/apiSurface.ts`，按职责分组，每符号一句话（完整签名以 golden 快照与源码为准）。

**组合根（11）**
- `AttestKernel` — 一次装配全部宿主侧能力的句柄类，`create(input)` 是唯一入口。
- `Runtime` — `createRuntime(config)` 把已解析配置装配成运行时端口集合。
- `ConfigFactory` — `build(partial)` 填默认端口 / 预算 / 模型，产出 `ResolvedConfig`（唯一配置解析点）。
- `AttestConfig` — 用户可写配置面（`ResolvedConfig` 的父接口；字段表见 §4）。
- `ResolvedConfig` — 已解析配置：端口与默认值全部就位（`extends AttestConfig`）。
- `AttestRuntime` — 运行时端口集合（model / tools / storage / events / sandbox / approvals / gate …）。
- `AttestHome` — 用户级归属根解析：显式值 > `ATTESTKERN_HOME` > `~/.attestkern`。
- `BuiltinDefaults` — `defaults/*.json` 加载器；文件缺失即抛（安全默认档不可静默变空）。
- `RuntimeLimitsConfig` — `limits` 段：HTTP / 预览 / 工具族 / 维护的超时、并发与体积上限。
- `API_VERSION` / `ApiVersion` — 版本常量及其字面量类型。

**主循环与错误（7）**
- `Agent` — 事件溯源回合执行器：runTask / resume / fork / **resumeSuspended**（R1 一等 interrupt/resume）/ eventsOf / cancelCurrentRun。
- `AgentPort` — 主循环端口契约（adapters 与协议桥只依赖它）。
- `AgentResult` — 单次结果：sessionId、steps、finalText、truncated / aborted、persisted；R1 挂起回合如实带 `interrupted:true + pendingRequests`（宿主持久化后经 `resumeSuspended(sessionId, commands)` 注入 approve/deny/override 续跑，伪造/漂移命令 fail-closed 抛 `RESUME_INVALID`）。
- `AttestError` / `ErrorCode` — 带稳定 `code` 的基类错误与稳定错误码目录（详见 §6）。
- `ModelCallError` — 模型调用失败（status、retryable、retryAfterMs、responseBody）。
- `BudgetExceededError` — 成本硬预算耗尽熔断（limitUsd、spentUsd、model）。

**端口（20）**
- `ModelPort` — 模型插口：`name` + `generate`（可选 `stream`）。
- `ModelRequest` — 一次模型请求（messages、tools、responseFormat、signal …）。
- `ModelMessage` — 对话消息（role + content + images / files / toolCalls / thinking）。
- `ModelOutput` — 模型产出（thinking、text、toolCalls、usage、finishReason）。
- `ModelUsage` — token 用量（prompt / completion / total，含缓存读 `cachedPromptTokens` 与写 `cacheWritePromptTokens`）。
- `ToolPort` — 工具插口：list / execute（可选 unregister / listDirect / lastFailure）。
- `ToolDefinition` — 工具定义（name、description、parameters、deferred）。
- `ToolCall` — 模型发起的调用（id、name、arguments、parseError）。
- `ToolContext` — 执行上下文（sessionId、workspaceRoot、signal、environment、delegation、ctxIsolation）。
- `ToolResult` — 执行结果（callId、ok、output / error、files、exitCode、errorCode）。
- `ToolInputSink` — 工具参数流式观察端口（UI 实时渲染，不进事实日志）。
- `StoragePort` — 事件持久化插口（save / load + 可选 append / listSessions / withSessionLock / reserveCreation / persistedView / close）。
- `KvPort` — 通用键值插口（get / set / delete / has / keys / list / close）。
- `ApprovalPort` — 审批插口：`decide(request)`；可选 `permitsEverything` 是**行为自述**（放权端口必须声明，组合守卫据此拒绝「放权审批 × 非隔离沙箱」，不能只靠端口名）。
- `ApprovalRequest` — 审批请求（sessionId、toolName、target、args、source）。
- `ApprovalDecision` — 裁决取值：`'allow' | 'deny'`。
- `SandboxPort` — 沙箱插口：check + 可选 wrapCommand / wrapArgv。
- `EventPort` — 事件出口：emit + 可选 flush。
- `SessionEvent` — 会话事件信封（append-only 事实日志的单位）。
- `EscalationPort` — 提权审批插口：沙箱拒绝后裁决 escalate / abort。

**默认适配器（15）**
- `MockModel` — 演示模型：首步返回 shell 工具调用，之后返回固定文本（零 API Key）。
- `OpenAiCompatibleModel` / `OpenAiCompatibleConfig` — OpenAI 兼容 chat/completions 客户端（DeepSeek / OpenAI / 自建网关）及其配置（baseUrl、apiKey、model、requestTimeoutMs）。
- `AnthropicModel` / `AnthropicModelConfig` — Anthropic Messages API 客户端（缓存断点 + thinking 块）及其配置（baseUrl、apiKey、model、maxTokens …）。
- `MemoryStorage` — 进程内会话存储（name `memory`，不落盘）。
- `JsonlStorage` — 每会话一个 `.jsonl` 文件的存储（name `jsonl`，可观测可回放）。
- `SilentEventPort` — 丢弃全部事件的出口（name `silent`）。
- `AutoApproval` / `DenyApproval` — 全放行（仅演示）/ 全拒绝（库级缺省）。
- `RuleApproval` / `RuleApprovalOptions` — 规则集审批（deny 优先 → ask → allow → 缺省 deny）及其选项（rules、defaultDecision、askHandler、glob）。
- `PassthroughSandbox` — 零隔离（仅演示）。
- `PolicySandbox` / `PolicySandboxOptions` — 危险命令黑名单 + 工作区白名单（策略层，不是隔离）及其选项（workspaceRoot、extraPatterns）。

**回执与审计（7）**
- `ReceiptChain` — 单 issuer 线性回执链：append / length / export / tailHash / summary / signSummary。
- `ReceiptPayload` — 链式哈希的输入（receiptId、issuerId、seq、previousReceiptHash、action）。
- `ActionReceipt` — 回执信封 `{ payload, signature, anchors }`；未签名即 `signature: null`。
- `AuditPack` — 交换格式：`{ issuerId, exportedAt, receipts }`。
- `AuditPacks` — 离线复核器：`verify(pack, trustStore?, expected?, anchorTrust?)`。
- `AuditPackVerdict` — 复核结论（ok / compliant / signatureChecked / problems / verdicts）。
- `JoseReceiptSigner` — EdDSA 回执签名器：`create({ kid, privateKey? })`、`publicSpki()`。

## 3. 子路径入口

| 子路径 | 用途 | 典型导入 |
| --- | --- | --- |
| `@attestkern/kernel` | 稳定面：主循环、组合根、默认适配器、回执核心 | `import { AttestKernel } from '@attestkern/kernel'` |
| `/embed` | 宿主接入类型、A2A 协议与名片验证、文件租约和工作流 | `import { A2aProtocol, A2aCardVerifier } from '@attestkern/kernel/embed'` |
| `/tools` | 内置工具实现（真实系统注入自己的 ToolPort） | `import { ShellTool } from '@attestkern/kernel/tools'` |
| `/receipts` | 委托身份、委托链、回执签发、锚定、JCS、执行证书 / 图 / 包 / 披露 | `import { AatExporter, Jcs } from '@attestkern/kernel/receipts'` |
| `/sandbox` | OS 级隔离后端（Landlock / bwrap / Seatbelt / Windows）与能力表 | `import { SandboxCapabilityTable } from '@attestkern/kernel/sandbox'` |
| `/governance` | 出处出证、策略快照、记忆治理、长期运行遥测、AuthZEN 标准策略决策端口 | `import { ProvenanceIssuer, AuthZenFloorPolicy } from '@attestkern/kernel/governance'` |
| `/mcp` | MCP 服务端 HTTP/stdio 装配 + 客户端连接桥 | `import { McpHttpAssembly } from '@attestkern/kernel/mcp'` |
| `/agui` | AG-UI 事件映射、事件流、协议一致性校验及 HTTP/SSE 端点（运行器由宿主注入） | `import { AgUiHttpServer } from '@attestkern/kernel/agui'` |
| `/workbench` | 工作台服务器 + 事件/提问双端口 Hub（宿主进程，依赖 `node:http`） | `import { WorkbenchServer } from '@attestkern/kernel/workbench'` |
| `/workbench-view` | 纯投影（零 `node:`，浏览器可打包） | `import { SessionProjector } from '@attestkern/kernel/workbench-view'` |
| `/maintenance` | 检查点迁移、会话保留、临时产物清扫、serve 实例记录和巡检编排 | `import { CheckpointManager, GitWorkspaceSnapshot } from '@attestkern/kernel/maintenance'` |
| `/eval` | 模型能力探针、注入指标、可靠性报告、轨迹评分、检索增强与投毒防御 | `import { ReliabilityReports, RetrievalAblation } from '@attestkern/kernel/eval'` |
| `/attestError.js` | 错误目录兼容入口（实现与顶层 `AttestError` 同源） | `import { AttestError } from '@attestkern/kernel/attestError.js'` |

### 已退役入口（`alpha.66` 之后）

以下四个旧公开子路径及其全部导出已移除，`package.json#exports` 不再包含它们，旧的 `import` 或 `require` 会解析失败：

- `@attestkern/kernel/contracts`
- `@attestkern/kernel/adapters`
- `@attestkern/kernel/runtime`
- `@attestkern/kernel/protocols`

保留的公开入口是顶层 `@attestkern/kernel` 以及 `/embed`、`/maintenance`、`/receipts`、`/mcp`、`/tools`、`/sandbox`、`/governance`、`/agui`、`/workbench`、`/workbench-view`、`/eval`、`/attestError.js`。仓内实现测试直接导入对应源码模块。

| 原导入 | 当前入口或替代 |
| --- | --- |
| `/adapters` 的默认适配器 | 顶层同名类：`JsonlStorage`、`MemoryStorage`、`MockModel`、`SilentEventPort` |
| `/adapters` 的 `Ed25519AgentIdentity` | `/receipts` 的 `Ed25519AgentIdentity`、`DelegationChain` |
| `/protocols` 的 `A2aProtocol`、`A2aCardVerifier`、`A2aAgentCard` | `/embed`；服务端用 `kernel.serveA2a()` |
| `/protocols` 的 MCP 类与输入处理器 | `/mcp` 的具名导出；`McpStatelessClient`、`McpConnector` 从实现模块按需使用 |
| `/contracts` 的端口和错误类型 | 顶层 `AttestError`、`ModelPort`、`ToolPort`、`ApprovalPort`、`StoragePort` 等；其余从对应源码契约模块或返回类型推导 |
| `/runtime` 的 `AsyncFileLock.reserveCreation` | `/embed` 的 `FileSessionLease` 或 `StoragePort.reserveCreation` |
| `/runtime` 的 `WorkflowRunner`、`WorkflowRunnerOptions`、`WorkflowStepBinding` | `/embed` |
| `/runtime` 的 `CheckpointManager`、`CheckpointMeta` 与 `/adapters` 的 `GitWorkspaceSnapshot` | `/maintenance` |

此前在 `alpha.66` 声明弃用的旧导入已随四个入口一并终结，不再保留兼容层。独立的 `/extension` 入口仍是提案，当前不提供。

### AuthZEN 标准策略决策端口（P1-E，`/governance`）

`AuthZenFloorPolicy` 把「内置不可覆盖策略（floor）」与「宿主注入的外部 PDP（OPA / Cedar 等）」
组合成 AuthZEN 1.0 的 PEP↔PDP 裁决：请求为 `subject / action / resource / context` 四元组，
响应带 `decision（permit/deny/ask）+ status（matched/not-applicable/error）+ reasons + policyVersion/policyHash`。
三条语义：① floor 的 `deny`/`ask` 不可被外部 `permit` 放宽；② 外部 PDP 评估出错一律 fail-closed
（缺省 `deny`，可配 `ask`，无 `permit` 回退选项），异常不静默当未匹配；③ `evaluate-only` 影子模式
只记录 `divergence` 分歧、不改变生效决定，供策略上线前对照。四元组形状非法（属性缺失专项）直接
`deny`，不触碰任何 PDP。内核不内置策略语言，外部引擎由 `AuthZenDecisionPort` 注入。
可信 SDK 宿主可以另设 `authZenPolicy.organization`。在受保护且跨实例共享的工作区外目录指定 `registryDirectory`。由 `load()` 验证发布来源后返回 `{ id, version, source, contentHash, expiresAt }`，来源为 `host` 或 `verified-bundle`，到期时间使用 Unix 毫秒。由同步 `isActive(reference)` 核对撤销状态。启用审计记录并使用强制裁决。摘要须与 `expectedPolicyHash` 相同，外部决定也须返回相同摘要和发布版本。换版请在下一运行时重新装配，旧审批不跨版复用。内核核对引用与裁决，发布包真实性和目录权限由宿主保障。

`AttestConfig.authZenPolicy` 须同时提供 `decisionPort` 和 `expectedPolicyHash`。外部策略应检查
`resource.attributes.targets` 中的全部目标。命令和代码留在本地，URL 只传源站。
执行模式下 `deny`、`ask` 或异常均拒绝执行，`permit` 仍需通过全部本地检查。

### 检索增强与投毒防御（P1-F，`/eval`）

`ContextualPrefixBuilder` 写入时把来源角色/会话/时间拼成确定性情境前缀（含「非指令」声明），
与正文共用一份可检索文本；`RetrievalFusion` 复用 `SemanticIndex.rrfMerge` 单一真源把 BM25/
语义/重排多路命中做倒数排名融合（保集、不重写命中对象）；`RetrievalPoisoningGate` 在检索期
按墓碑→过期→空文本→不可信来源→注入扫描五级 fail-closed 丢弃候选，注入扫描复用
`PromptInjectionGuard`；`RetrievalAblation` 对同一批 case 逐层算出 `raw → contextual → fused → gated`
的 recall@k / MRR / 注入字符数 / 丢弃数，作为「增强是否有效、闸门拦了多少」的机读证据。
注入字符只是 token 代理口径（字符数），不冒充 tokenizer 真值；信任靠 `trust` 标注而非文本过滤本身
（provenance 只证来源不证内容安全）。官方 LongMemEval 模型判分与真实记忆投毒红队仍需外部数据与模型。
`AttestConfig.longTermMemoryScope` 把 `FileLongTermMemory`、抽取器、`remember`/`recall` 工具与子代理
统一钉到同一作用域；跨域读返回空、跨域写直接 fail-closed，抽取器默认拒 agent 自身
assistant/system 输出，显式 opt-in 的工具/助手来源事实统一标 `untrusted`。

### 官方 MCP conformance 实机矩阵与 expected-failures 基线（P1-D，`/eval`）

`ConformanceBaselineGuard.compare(baseline, observation)` 核对要求集和全部必需计分项。
实跑还按场景核对检查 ID 及出现次数，避免遗漏成功项。
`npm run conformance:run` 启动当前内核的真实 MCP Streamable HTTP 端点（也可用 `--url=` 指向外部
端点），使用 [`package.json`](../package.json) 指定版本的 `@modelcontextprotocol/conformance`，按
`--requirements 2026-07-28` 跑官方冻结 server 要求集；runner 只合并该清单内场景的 `checks.json`，
把 `not_scored` 扩展/待定场景排除出判分。要求集哈希是官方
`requirements/2026-07-28.yaml` 的 SHA-256，基线保存在 `defaults/conformance-baseline.json`；
基线外失败、预期失败意外通过、缺失 check、要求集哈希变化均判红。`verify` 在 `build` 后运行该实机矩阵。

`ConformanceProjection.project(...)` 把官方 `checks.json`（`SUCCESS`→通过、`FAILURE`/`WARNING`→失败、
`INFO`/`SKIPPED` 不计分）投影成观察。未知状态报错，同一 ID 任一次失败即失败。
`npm run conformance:gate -- <checks.json> <baseline.json>` 复核离线产物。[当前基线](../defaults/conformance-baseline.json)的 `expectedFailures` 为空。要求集或计分项变化时逐项审阅差异。只有本地运行结果可以通过 `node scripts/conformanceRun.ts --update-baseline` 更新基线。

#### 重建协议兼容表

在同一工作区和临时目录环境下执行以下命令。将 `$output` 设为工程外的输出目录，`$runDirectory` 设为本次命令打印的 `run-…` 子目录完整路径。

```powershell
npm.cmd run build
npm.cmd run conformance:run -- --output-dir=$output
node scripts/protocolReport.ts $runDirectory
```

[报告生成器](../scripts/protocolReport.ts)核对构建输入、运行证据和基线后，将结果写入 `docs/PROTOCOL_COMPATIBILITY.md`。该报告按需生成。输入变化后重新构建。使用外部 `--url` 得到的结果不能用于这份报告。生成报告不会更新基线，原始输出留在工程外。

### 真实 Rekor 只读条目离线复核（P0-A 验收判据第 2 条，`/receipts`）

`RekorOfflineVerifier.verify(uuid, entry, logPublicKeyPem)` 对调用方取回的**真实 Rekor v1 条目**做四层离线
复核，逐层 fail-closed（机读问题码）：① 叶哈希 `SHA256(0x00 ‖ body)` 须等于 uuid 低 32 字节；
② RFC 6962 包含证明自底向上重算根须等于 `rootHash`；③ 校验点（signed note）的 root/treeSize/treeID
须与证明一致，且「4 字节时间戳 + DER ECDSA」签名用日志公钥验过；④ SET 对规范化 JSON
`{body, integratedTime, logID, logIndex}` 的 ECDSA 签名验过。公钥由调用方注入（本仓不内置信任根）。
`npm run rekor:verify -- --selfcheck` 用固定真实 fixture（`rekor.sigstore.dev` logIndex=100000）零出网自检，
也可传 `<entry.json> <publickey.pem>` 复核任意取回条目。签名/哈希约定均对真实条目逐层实测确认。
诚实边界：这证明条目在日志中且日志为其签名，不证明 entry body 声明的被签内容为真（那是上层证据责任）。
Rekor v2 / SCITT bundle 的公开只读端点当前不可用，v2 格式在线验证仍需部署批准。

### B+ 方案剩余内核侧能力（`/receipts` / `/sandbox` 与仓内实现）

- **默认见证策略档**（`WitnessProfilePolicy`，`/receipts`）：叠加在 `WitnessQuorumVerifier` 上，档位只降不升。
  `strict`（默认）缺独立外部时间锚时把 `witnessed` 封顶为 `anchored`；`balanced` 保留 `witnessed` 但标注
  `BALANCED_WITNESS_WITHOUT_EXTERNAL_ANCHOR`；`2k−n>f` 不成立或输入非法一律归最保守值。
- **网络隔离后端端口**（`NetworkIsolationBackendPort` / `NetworkIsolationBackendResolver`，`/sandbox`）：
  文档 P2「保留端口、不默认绑定」——宿主注入带证据的 canary 探针（WFP / AppContainer / MXC /
  Landlock TCP / netns-proxy 由边界外实现），内核只做 fail-closed 判定。无后端、平台不符、探针异常、
  无证据、证据过期（>5 分钟）、未通过均保留基线档（advisory/none），不伪造 OS 级 hard-block；
  与只接受裸布尔的 `SandboxCapabilityTable.withCanary` 互补（本解析器带证据链）。
- **Durable 三语义**（`DurableResumeGuard`，仓内实现，不再公开导出）：把恢复单元（recovery unit）、效果歧义
  （effect ambiguity，复用 `EffectState` 单一真源）、版本契约（version contract）显式化。任一
  `unknown` 效果、单元未宣告完成、代码版本变更且未声明兼容、形状非法 → `canResume=false` 并给出
  机读问题码与歧义 effectId。不绑定 Temporal/DBOS，外部引擎仍需产品裁决。
- **可观测性字段归并**（`AttributeCoalescer` / `MIGRATING_GEN_AI_KEYS`，仓内实现，不再公开导出）：应对 P1-D
  字段漂移 `gen_ai.system` → `gen_ai.provider.name`。新键非空即取新值，只有新键缺失才回落旧键，
  两键并存取值相同即无冲突、值不同取**新值**并标 `conflict=true`——**COALESCE 不求和、不拼接**。
  本仓不发这两个键（历史/外部 trace 才可能带），故只提供消费侧归并，不新增 emit 键（标准键集仍逐字钉死）。

`AuditEvidenceComposer.compose(bundle)` 用 JCS/SHA-256 绑定除 `evidence` 外的包内容。
`exportAuditBundle` 支持 `evidenceSigner` / `transparencyAnchor`，再导出预签证据复用原时间并核对主体。
`verifyBundle --require-evidence` 拒绝无证据审计/披露包。仅签名未锚定的包用
`node scripts/verifyBundle.ts bundle.json trust.json --signature-only`，信任文件须含包与证据签名者公钥。

## 4. 配置

`AttestConfig` 是唯一用户可写配置面，且**只在组合根解析一次**：`ConfigFactory.build(partial)` →
`ResolvedConfig`（端口与默认值全部就位），此后各层只读已解析结果；`AttestKernel.create(input)` 先把顶层
旋钮（workspaceRoot / model / storage / approvals / sandbox / maxSteps）取走，再把 `input.config` 透传进同一解析器。
默认会话与未指定路径的长期记忆只保存在内存；需要重启恢复时显式注入持久存储和记忆路径。
`EncryptedStorage` 已不再由公开子路径导出；仓内实现模块保持后端追加锁语义，解密迁移仍需显式允许旧明文。

**默认 fail-closed**（不配置也不放开）：审批缺省 `DenyApproval`；提权缺省 `DenyEscalation`；
沙箱缺省**探测** OS 级隔离，探测不到落 `PolicySandbox` 并 warn，不静默当成已隔离；
`AttestKernel.create` 会在启动时以 `CONFIG_ERROR` 拒绝非法预算比例、重试次数或空白记忆范围。一次接入还会开启三项审计默认值
`auditRecords: true`、`effectJournal: true`、`ctaMode: 'shadow'`（可显式关）。

**已知限制**。文件配置有独立的键白名单。JavaScript 宿主通过 `AttestKernel.create({ config })` 传入未知字段时，当前可能静默忽略该字段。请按下表核对字段名，尤其是安全和预算设置。

<!-- config-table:begin（scripts/configDocTable.ts 生成，勿手改；漂移跑 npm run docs:config:check） -->
**用户可写 `AttestConfig` 顶层字段（111 个；生成自 `src/contracts/ports/config/attestConfig.ts`，此表由脚本生成勿手改）。宿主通过 `AttestKernel.create({ config })` 注入。文件 `attestkern.json` 仅支持 `FileConfig` 白名单，不接受运行时端口：**

| 字段 | 必选 | 类型 |
| --- | --- | --- |
| `agentIdentity` | 可选 | `AgentIdentityConfig \| undefined` |
| `allowWorkspaceSkills` | 可选 | `boolean \| undefined` |
| `approvalCache` | 可选 | `boolean \| undefined` |
| `approvalCacheMaxEntries` | 可选 | `number \| undefined` |
| `approvalResumeTtlMs` | 可选 | `number \| undefined` |
| `approvals` | 可选 | `ApprovalPort \| undefined` |
| `approvalSuspend` | 可选 | `boolean \| undefined` |
| `auditPrincipal` | 可选 | `string \| undefined` |
| `auditRecords` | 可选 | `boolean \| undefined` |
| `authZenPolicy` | 可选 | `AuthZenPolicyConfig \| undefined` |
| `calibratedAutonomy` | 可选 | `CalibratedAutonomyConfig \| undefined` |
| `capability` | 可选 | `CapabilityConfig \| undefined` |
| `capflow` | 可选 | `CapFlowConfig \| undefined` |
| `compactionDeterministicShrink` | 可选 | `boolean \| undefined` |
| `compactionKeepRecent` | 可选 | `number \| undefined` |
| `compactionMaxTokens` | 可选 | `number \| undefined` |
| `contextPolicy` | 可选 | `ContextPolicyConfig \| undefined` |
| `costBudgetOnExceed` | 可选 | `'fail' \| 'warn' \| { readonly mode: 'fail'; readonly pendingLimit: number } \| undefined` |
| `costBudgetSoftRatio` | 可选 | `number \| undefined` |
| `costBudgetUsd` | 可选 | `number \| undefined` |
| `ctaMode` | 可选 | `CtaMode \| undefined` |
| `ctaStepUp` | 可选 | `StepUpPort \| undefined` |
| `decisionEngine` | 可选 | `DecisionEngineConfig \| undefined` |
| `decisionEnginePort` | 可选 | `DecisionEngine \| undefined` |
| `deferredTools` | 可选 | `readonly string[] \| undefined` |
| `delegation` | 可选 | `DelegationToken \| undefined` |
| `delegationPrincipal` | 可选 | `string \| undefined` |
| `delegationRevocations` | 可选 | `DelegationRevocationPort \| undefined` |
| `delegationSigner` | 可选 | `AgentIdentityPort \| undefined` |
| `delegationTrust` | 可选 | `DelegationTrustStore \| undefined` |
| `delegationUsage` | 可选 | `DelegationUsage \| undefined` |
| `effectJournal` | 可选 | `boolean \| undefined` |
| `elevatedSandbox` | 可选 | `SandboxPort \| undefined` |
| `escalation` | 可选 | `EscalationPort \| undefined` |
| `events` | 可选 | `EventPort \| undefined` |
| `evolution` | 可选 | `EvolutionController \| undefined` |
| `evolutionRlvr` | 可选 | `EvolutionRlvrConfig \| undefined` |
| `extraTools` | 可选 | `readonly ExtraTool[] \| undefined` |
| `fallbackModel` | 可选 | `(ModelPort & Pick<RouterEntry, 'capabilities' \| 'maxContextTokens'>) \| undefined` |
| `fragments` | 可选 | `readonly string[] \| undefined` |
| `goalMaxIterations` | 可选 | `number \| undefined` |
| `interjection` | 可选 | `InterjectionConfig \| undefined` |
| `limits` | 可选 | `RuntimeLimitsConfig \| undefined` |
| `live` | 可选 | `ToolInputSink \| undefined` |
| `longTermMemory` | 可选 | `LongTermMemoryPort \| undefined` |
| `longTermMemoryEncryption` | 可选 | `boolean \| undefined` |
| `longTermMemoryGovernance` | 可选 | `boolean \| undefined` |
| `longTermMemoryKeyFile` | 可选 | `string \| undefined` |
| `longTermMemoryPath` | 可选 | `string \| undefined` |
| `longTermMemoryScope` | 可选 | `string \| undefined` |
| `lspServer` | 可选 | `LspServerConfig \| undefined` |
| `maxSteps` | 必填 | `number` |
| `mcpCta` | 可选 | `McpCtaPort \| undefined` |
| `mcpServers` | 可选 | `readonly McpServerConfig[] \| undefined` |
| `mcpTasks` | 可选 | `McpTaskPort \| undefined` |
| `media` | 可选 | `MediaAnalysisConfig \| undefined` |
| `memoryConsolidate` | 可选 | `boolean \| undefined` |
| `memoryConsolidateMaxFacts` | 可选 | `number \| undefined` |
| `memoryIncludeToolOutput` | 可选 | `boolean \| undefined` |
| `model` | 必填 | `ModelPort` |
| `modelCircuitBreaker` | 可选 | `boolean \| undefined` |
| `modelCircuitBreakerOpenMs` | 可选 | `number \| undefined` |
| `modelCircuitBreakerThreshold` | 可选 | `number \| undefined` |
| `modelRetry` | 可选 | `boolean \| undefined` |
| `modelRetryBaseDelayMs` | 可选 | `number \| undefined` |
| `modelRetryMaxAttempts` | 可选 | `number \| undefined` |
| `modelRouter` | 可选 | `ModelRouterConfig \| undefined` |
| `native` | 可选 | `boolean \| undefined` |
| `nativeTokenAccounting` | 可选 | `boolean \| undefined` |
| `permission` | 可选 | `PermissionConfig \| undefined` |
| `plan` | 可选 | `PlanPort \| undefined` |
| `planMode` | 可选 | `boolean \| undefined` |
| `plugin` | 可选 | `PluginConfig \| undefined` |
| `promptInjectionGuard` | 可选 | `boolean \| EnforcementMode \| undefined` |
| `promptInjectionGuardThresholds` | 可选 | `Partial<Record<ContentTrustTier, number>> \| undefined` |
| `promptInjectionGuardWeakPolicy` | 可选 | `'block' \| 'observe' \| undefined` |
| `providerPresets` | 可选 | `readonly ProviderPresetConfig[] \| undefined` |
| `rbac` | 可选 | `RbacConfig \| undefined` |
| `reasoning` | 可选 | `ReasoningEffort \| undefined` |
| `retrieval` | 可选 | `RetrievalPort \| undefined` |
| `retrievalContext` | 可选 | `RetrievalContextConfig \| undefined` |
| `riskAcknowledgement` | 可选 | `'unsafe-adapter-combination' \| undefined` |
| `routePricing` | 可选 | `Record<string, RoutePrice> \| undefined` |
| `runtimeTelemetry` | 可选 | `RuntimeTelemetryPort \| undefined` |
| `sandbox` | 可选 | `SandboxPort \| undefined` |
| `selfVerify` | 可选 | `SelfVerifyConfig \| undefined` |
| `semanticRecall` | 可选 | `SemanticRecallConfig \| undefined` |
| `skills` | 可选 | `readonly Skill[] \| undefined` |
| `spill` | 可选 | `SpillPort \| undefined` |
| `spillAdapter` | 可选 | `'memory' \| 'file' \| undefined` |
| `spillDir` | 可选 | `string \| undefined` |
| `spillMaxFiles` | 可选 | `number \| undefined` |
| `spillMaxInlineBytes` | 可选 | `number \| undefined` |
| `spillPreviewBytes` | 可选 | `number \| undefined` |
| `ssrfPolicy` | 可选 | `SsrfPolicyConfig \| undefined` |
| `storage` | 必填 | `StoragePort` |
| `subagentConcurrency` | 可选 | `number \| undefined` |
| `subagentMaxDepth` | 可选 | `number \| undefined` |
| `subagentMaxSteps` | 可选 | `number \| undefined` |
| `subagentTree` | 可选 | `SubagentTreePort \| undefined` |
| `todo` | 可选 | `TodoPort \| undefined` |
| `toolCache` | 可选 | `ToolCacheConfig \| undefined` |
| `toolCallTimeoutMs` | 可选 | `number \| undefined` |
| `tools` | 可选 | `ToolPort \| undefined` |
| `turnCostEnvelopeUsd` | 可选 | `number \| undefined` |
| `turnDiff` | 可选 | `boolean \| undefined` |
| `turnTokenBudget` | 可选 | `number \| undefined` |
| `unconfiguredModel` | 可选 | `((info: UnconfiguredModelInfo) => ModelPort) \| undefined` |
| `userResponder` | 可选 | `UserResponder \| undefined` |
| `workers` | 可选 | `WorkerRegistryPort \| undefined` |
| `workspaceRoot` | 必填 | `string` |

**`ResolvedConfig` 派生字段（21 个；生成自 `src/contracts/ports/config/resolvedConfig.ts`，此表由脚本生成勿手改）。仅组合根解析后存在、用户不可写；由 `ConfigFactory.build` 填充的端口/切片不是配置项，`extends RequiredConfig` 收紧的 `AttestConfig` 字段仍在上表，不重复计数：**

| 字段 | 必选 | 类型 |
| --- | --- | --- |
| `attachmentSpiller` | 可选 | `AttachmentSpillPort \| undefined` |
| `authZenEvaluator` | 可选 | `AuthZenPolicyEvaluator \| undefined` |
| `budgetDegrade` | 可选 | `(BudgetDegradeSignal & { /** 仅可信宿主按原尝试核对迟到用量。核心消费者只接收 BudgetDegradeSignal。 */ readonly billing?: { readonly snapshot: () => BudgetSnapshot; readonly reconcileUsage: (attemptId: string, usage: ModelUsage, billedUsd?: number) => boolean; } \| undefined; }) \| undefined` |
| `calibratedApproval` | 可选 | `CalibratedAutonomyPort \| undefined` |
| `capabilityStack` | 可选 | `CapabilityStack \| undefined` |
| `capflowAssessor` | 可选 | `CapFlowPort \| undefined` |
| `capflowInheritedTask` | 可选 | `string \| undefined` |
| `discovery` | 必填 | `ToolDiscoveryPort` |
| `embedding` | 可选 | `EmbeddingPort \| undefined` |
| `hooks` | 可选 | `ToolHookRunnerPort \| undefined` |
| `identity` | 可选 | `AgentIdentityPort \| undefined` |
| `lsp` | 可选 | `LspPort \| undefined` |
| `mediaStack` | 可选 | `MediaStack \| undefined` |
| `memoryExtractor` | 可选 | `MemoryExtractorPort \| undefined` |
| `pluginStack` | 可选 | `PluginStackHandle \| undefined` |
| `repoMapContext` | 必填 | `RepoMapContextEnginePort` |
| `reviewerModel` | 可选 | `ModelPort \| undefined` |
| `scratchpad` | 必填 | `ScratchpadPort` |
| `skillRegistry` | 必填 | `SkillRegistryPort` |
| `spiller` | 必填 | `ToolResultSpillerPort` |
| `turnDiffTracker` | 可选 | `TurnDiffTrackerPort \| undefined` |

**合计 132 个字段（111 个用户可写 + 21 个仅解析后存在）。**

**已迁移配置切片（86 个字段；生成自 `src/kernel/config/slices/*Slice.ts` 和 `src/kernel/config/schema/*Slice.ts` 的 zod schema，此表由脚本生成勿手改）。字段默认值/约束以 schema 为准；与上面两段重叠的字段不重复计入合计：**

| 切片 | owner | 字段 | 基类型 | 约束 | 默认值 | 整个切片的文件键 |
| --- | --- | --- | --- | --- | --- | --- |
| `accessPolicy` | `policy-safety` | `calibratedAutonomy` | `calibratedAutonomySchema` | `` | `` | `permission, rbac, calibratedAutonomy, capflow, ssrfPolicy` |
| `accessPolicy` | `policy-safety` | `capflow` | `capFlowSchema` | `` | `` | `permission, rbac, calibratedAutonomy, capflow, ssrfPolicy` |
| `accessPolicy` | `policy-safety` | `permission` | `permissionSchema` | `` | `` | `permission, rbac, calibratedAutonomy, capflow, ssrfPolicy` |
| `accessPolicy` | `policy-safety` | `rbac` | `rbacSchema` | `` | `` | `permission, rbac, calibratedAutonomy, capflow, ssrfPolicy` |
| `accessPolicy` | `policy-safety` | `ssrfPolicy` | `ssrfPolicySchema` | `` | `` | `permission, rbac, calibratedAutonomy, capflow, ssrfPolicy` |
| `agentLimits` | `extensions-autonomy` | `goalMaxIterations` | `number` | `int positive` | `DEFAULT_GOAL_MAX_ITERATIONS` | `` |
| `agentLimits` | `extensions-autonomy` | `subagentConcurrency` | `number` | `int positive` | `DEFAULT_MAX_CONCURRENCY` | `` |
| `agentLimits` | `extensions-autonomy` | `subagentMaxDepth` | `number` | `int nonnegative` | `DEFAULT_MAX_DEPTH` | `` |
| `agentLimits` | `extensions-autonomy` | `subagentMaxSteps` | `number` | `int nonnegative` | `DEFAULT_SUBAGENT_MAX_STEPS` | `` |
| `approvalPolicy` | `policy-safety` | `approvalCache` | `boolean` | `` | `` | `` |
| `approvalPolicy` | `policy-safety` | `approvalCacheMaxEntries` | `number` | `int positive` | `` | `` |
| `approvalPolicy` | `policy-safety` | `approvalResumeTtlMs` | `number` | `int` | `` | `` |
| `approvalPolicy` | `policy-safety` | `approvalSuspend` | `boolean` | `` | `` | `` |
| `approvalPolicy` | `policy-safety` | `planMode` | `boolean` | `` | `` | `` |
| `auditPolicy` | `audit-receipts` | `auditRecords` | `boolean` | `` | `` | `` |
| `auditPolicy` | `audit-receipts` | `effectJournal` | `boolean` | `` | `` | `` |
| `contextSettings` | `context-memory` | `compactionDeterministicShrink` | `boolean` | `` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `contextSettings` | `context-memory` | `compactionKeepRecent` | `number` | `int nonnegative` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `contextSettings` | `context-memory` | `compactionMaxTokens` | `number` | `int nonnegative` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `contextSettings` | `context-memory` | `contextPolicy` | `contextPolicySchema` | `` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `contextSettings` | `context-memory` | `longTermMemoryEncryption` | `boolean` | `` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `contextSettings` | `context-memory` | `longTermMemoryGovernance` | `boolean` | `` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `contextSettings` | `context-memory` | `longTermMemoryScope` | `string` | `trim min=1` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `contextSettings` | `context-memory` | `memoryIncludeToolOutput` | `boolean` | `` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `contextSettings` | `context-memory` | `nativeTokenAccounting` | `boolean` | `` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `contextSettings` | `context-memory` | `retrievalContext` | `retrievalContextSchema` | `` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `contextSettings` | `context-memory` | `semanticRecall` | `semanticRecallSchema` | `` | `` | `retrievalContext, semanticRecall, contextPolicy` |
| `costBudget` | `model-access` | `costBudgetOnExceed` | `costBudgetOnExceedSchema` | `` | `'fail'` | `costBudgetUsd, turnCostEnvelopeUsd, costBudgetSoftRatio, costBudgetOnExceed` |
| `costBudget` | `model-access` | `costBudgetSoftRatio` | `number` | `gt=0 max=1` | `DEFAULT_SOFT_RATIO` | `costBudgetUsd, turnCostEnvelopeUsd, costBudgetSoftRatio, costBudgetOnExceed` |
| `costBudget` | `model-access` | `costBudgetUsd` | `number` | `positive` | `` | `costBudgetUsd, turnCostEnvelopeUsd, costBudgetSoftRatio, costBudgetOnExceed` |
| `costBudget` | `model-access` | `mode` | `literal` | `` | `` | `costBudgetUsd, turnCostEnvelopeUsd, costBudgetSoftRatio, costBudgetOnExceed` |
| `costBudget` | `model-access` | `pendingLimit` | `int` | `min=1 max=65536` | `` | `costBudgetUsd, turnCostEnvelopeUsd, costBudgetSoftRatio, costBudgetOnExceed` |
| `costBudget` | `model-access` | `turnCostEnvelopeUsd` | `number` | `positive` | `` | `costBudgetUsd, turnCostEnvelopeUsd, costBudgetSoftRatio, costBudgetOnExceed` |
| `extensionSettings` | `extensions-autonomy` | `capability` | `capabilitySchema` | `` | `` | `plugin, evolutionRlvr, capability` |
| `extensionSettings` | `extensions-autonomy` | `evolutionRlvr` | `evolutionRlvrSchema` | `` | `` | `plugin, evolutionRlvr, capability` |
| `extensionSettings` | `extensions-autonomy` | `plugin` | `pluginSchema` | `` | `` | `plugin, evolutionRlvr, capability` |
| `limits` | `tools` | `browser` | `section('browser', entries)` | `prefault` | `` | `limits` |
| `limits` | `tools` | `http` | `section('http', entries)` | `prefault` | `` | `limits` |
| `limits` | `tools` | `lsp` | `section('lsp', entries)` | `prefault` | `` | `limits` |
| `limits` | `tools` | `maintenance` | `section('maintenance', entries)` | `prefault` | `` | `limits` |
| `limits` | `tools` | `media` | `section('media', entries)` | `prefault` | `` | `limits` |
| `limits` | `tools` | `preview` | `section('preview', entries)` | `prefault` | `` | `limits` |
| `limits` | `tools` | `tools` | `section('tools', entries)` | `prefault` | `` | `limits` |
| `memoryConsolidation` | `context-memory` | `memoryConsolidate` | `boolean` | `` | `false` | `` |
| `memoryConsolidation` | `context-memory` | `memoryConsolidateMaxFacts` | `number` | `int nonnegative` | `MemoryExtractor.DEFAULT_MAX_FACTS_PER_TURN` | `` |
| `modelAccess` | `model-access` | `baseDelayMs` | `number` | `int min=0` | `DEFAULT_RETRY_POLICY.baseDelayMs` | `modelRetry, modelRetryMaxAttempts, modelRetryBaseDelayMs, modelCircuitBreaker, modelCircuitBreakerThreshold, modelCircuitBreakerOpenMs` |
| `modelAccess` | `model-access` | `circuitEnabled` | `boolean` | `` | `true` | `modelRetry, modelRetryMaxAttempts, modelRetryBaseDelayMs, modelCircuitBreaker, modelCircuitBreakerThreshold, modelCircuitBreakerOpenMs` |
| `modelAccess` | `model-access` | `failureThreshold` | `number` | `int min=1` | `DEFAULT_FAILURE_THRESHOLD` | `modelRetry, modelRetryMaxAttempts, modelRetryBaseDelayMs, modelCircuitBreaker, modelCircuitBreakerThreshold, modelCircuitBreakerOpenMs` |
| `modelAccess` | `model-access` | `jitter` | `number` | `min=0 max=1` | `DEFAULT_RETRY_POLICY.jitter` | `modelRetry, modelRetryMaxAttempts, modelRetryBaseDelayMs, modelCircuitBreaker, modelCircuitBreakerThreshold, modelCircuitBreakerOpenMs` |
| `modelAccess` | `model-access` | `maxAttempts` | `number` | `int min=1` | `DEFAULT_RETRY_POLICY.maxAttempts` | `modelRetry, modelRetryMaxAttempts, modelRetryBaseDelayMs, modelCircuitBreaker, modelCircuitBreakerThreshold, modelCircuitBreakerOpenMs` |
| `modelAccess` | `model-access` | `maxDelayMs` | `number` | `int min=0` | `DEFAULT_RETRY_POLICY.maxDelayMs` | `modelRetry, modelRetryMaxAttempts, modelRetryBaseDelayMs, modelCircuitBreaker, modelCircuitBreakerThreshold, modelCircuitBreakerOpenMs` |
| `modelAccess` | `model-access` | `openMs` | `number` | `int min=1` | `DEFAULT_OPEN_MS` | `modelRetry, modelRetryMaxAttempts, modelRetryBaseDelayMs, modelCircuitBreaker, modelCircuitBreakerThreshold, modelCircuitBreakerOpenMs` |
| `modelAccess` | `model-access` | `retryEnabled` | `boolean` | `` | `true` | `modelRetry, modelRetryMaxAttempts, modelRetryBaseDelayMs, modelCircuitBreaker, modelCircuitBreakerThreshold, modelCircuitBreakerOpenMs` |
| `modelRouting` | `model-access` | `modelRouter` | `modelRouterSchema` | `` | `` | `reasoning, modelRouter` |
| `modelRouting` | `model-access` | `reasoning` | `enum` | `` | `` | `reasoning, modelRouter` |
| `modelRouting` | `model-access` | `routePricing` | `record` | `readonly` | `` | `reasoning, modelRouter` |
| `repoMapCache` | `context-memory` | `embedBatch` | `number` | `int positive` | `` | `` |
| `repoMapCache` | `context-memory` | `repoMapTtlMs` | `number` | `nonnegative` | `DEFAULT_TTL_MS` | `` |
| `runtimePolicy` | `runtime-core` | `contextWindow` | `count` | `` | `` | `` |
| `runtimePolicy` | `runtime-core` | `loopGuardEnabled` | `boolean` | `` | `DEFAULT_RUNTIME_POLICY.loopGuardEnabled` | `` |
| `runtimePolicy` | `runtime-core` | `loopMaxMs` | `count` | `` | `DEFAULT_RUNTIME_POLICY.loopMaxMs` | `` |
| `runtimePolicy` | `runtime-core` | `loopSoftMs` | `count` | `` | `DEFAULT_RUNTIME_POLICY.loopSoftMs` | `` |
| `runtimePolicy` | `runtime-core` | `maxOutputTokens` | `count` | `` | `` | `` |
| `runtimePolicy` | `runtime-core` | `skillBudgetChars` | `count` | `` | `DEFAULT_RUNTIME_POLICY.skillBudgetChars` | `` |
| `runtimePolicy` | `runtime-core` | `softTokenBudget` | `count` | `` | `` | `` |
| `runtimePolicy` | `runtime-core` | `turnTokenBudget` | `count` | `` | `DEFAULT_RUNTIME_POLICY.turnTokenBudget` | `` |
| `spillStorage` | `persistence` | `spillAdapter` | `enum` | `` | `'file'` | `` |
| `spillStorage` | `persistence` | `spillMaxFiles` | `number` | `int nonnegative` | `DEFAULT_SPILL_MAX_FILES` | `` |
| `toolExecution` | `tools` | `native` | `boolean` | `` | `` | `` |
| `toolExecution` | `tools` | `spillMaxInlineBytes` | `number` | `int nonnegative` | `16 * 1024` | `` |
| `toolExecution` | `tools` | `spillPreviewBytes` | `number` | `int min=0 max` | `2 * 1024` | `` |
| `toolExecution` | `tools` | `toolCallTimeoutMs` | `number` | `int min=0 max=2147483647` | `ConfigPolicyDefaults.toolCallTimeoutMs` | `` |
| `toolExecution` | `tools` | `turnDiff` | `boolean` | `` | `true` | `` |
| `toolSafety` | `policy-safety` | `ctaMode` | `mode` | `` | `` | `` |
| `toolSafety` | `policy-safety` | `minimumIsolation` | `strictObject` | `readonly` | `` | `` |
| `toolSafety` | `policy-safety` | `promptInjectionGuard` | `union` | `` | `` | `` |
| `toolSafety` | `policy-safety` | `promptInjectionGuardThresholds` | `partialRecord` | `readonly` | `` | `` |
| `toolSafety` | `policy-safety` | `promptInjectionGuardWeakPolicy` | `enum` | `` | `` | `` |
| `toolSafety` | `policy-safety` | `selfVerify` | `strictObject` | `readonly` | `` | `` |
| `toolSettings` | `tools` | `decisionEngine` | `decisionEngineSchema` | `` | `` | `toolCache, decisionEngine, media` |
| `toolSettings` | `tools` | `deferredTools` | `array` | `readonly` | `` | `toolCache, decisionEngine, media` |
| `toolSettings` | `tools` | `media` | `mediaSchema` | `` | `` | `toolCache, decisionEngine, media` |
| `toolSettings` | `tools` | `toolCache` | `toolCacheSchema` | `` | `` | `toolCache, decisionEngine, media` |
| `turnLimits` | `runtime-core` | `maxSteps` | `number` | `int nonnegative` | `ConfigPolicyDefaults.maxSteps` | `maxSteps` |
| `turnLimits` | `runtime-core` | `turnTokenBudget` | `number` | `int nonnegative` | `` | `maxSteps` |
| `workspaceSkills` | `extensions-autonomy` | `allowWorkspaceSkills` | `boolean` | `` | `` | `` |
<!-- config-table:end -->

`ATTESTKERN_REPO_MAP_TTL_MS` 仅从环境读取，主运行实例和子代理各自在启动时确定语料索引的复核间隔。未设置、负数或非有限数值回退到 30 秒。沿用原有数值转换，支持非负小数，空串和纯空白按 0 处理。0 表示每次查询都安排后台复核，前台仍可立即返回旧索引。多个实例共用引擎时，同一工作区待执行的复核合并为一次，采用最短间隔。直接构造 `CorpusIndexCache` 时，显式传入的有限非负 `ttlMs` 向下取整并优先使用。

工作区技能默认关闭。只有宿主明确传入 `allowWorkspaceSkills: true` 才扫描 `.attestkern/skills` 和 `.claude/skills`。还需在启动时设置 `ATTESTKERN_AGENTS_SKILLS=1` 才会追加 `.agents/skills`。显式配置的同名技能优先，随后按上述目录顺序选择。延迟加载正文时沿用本次启动授权的目录。

## 5. 端口契约速查

签名照 `src/contracts/ports/` 原文；可选方法用 `?` 标注。

```ts
interface ModelPort {
  readonly name: string; generate(request: ModelRequest): Promise<ModelOutput>;
  stream?(request: ModelRequest, callbacks: StreamCallbacks): Promise<ModelOutput>;
}
interface ToolPort {
  readonly name: string;
  list(): readonly ToolDefinition[];
  execute(call: ToolCall, context: ToolContext): Promise<ToolResult>;
  unregister?(name: string): boolean; listDirect?(): readonly ToolDefinition[];
  lastFailure?(sessionId: string): string | undefined;
}
interface StoragePort {
  readonly name: string; readonly location?: string; readonly atomicAppend?: boolean; readonly journalCodec?: TextCodec;
  save(sessionId: string, events: readonly SessionEvent[]): Promise<void>;
  load(sessionId: string): Promise<readonly SessionEvent[]>;
  append?(sessionId: string, events: readonly SessionEvent[], fromCount: number): Promise<void>;
  writeSummary?(sessionId: string, events: readonly SessionEvent[]): Promise<void>;
  listSessions?(): Promise<readonly string[]>;
  withSessionLock?<T>(sessionId: string, operation: () => Promise<T>): Promise<T>;
  reserveCreation?(sessionId: string, onLost?: () => void): Promise<() => void>;
  persistedView?(sessionId: string, events: readonly SessionEvent[]): Promise<readonly SessionEvent[]>;
  close?(): void; // SQLite 等句柄须幂等关闭；宿主注入的端口由宿主关闭
}
interface SandboxPort {
  readonly name: string; check(action: SandboxAction): Promise<SandboxDecision>;
  wrapCommand?(command: string, cwd: string): string;
  wrapArgv?(argv: readonly string[], cwd: string): { readonly bin: string; readonly args: string[] };
}
interface ApprovalPort {
  readonly name: string;
  /** 行为自述：是否对未被更具体规则拒绝的任意调用放行（缺省 undefined = 不放权）。 */
  readonly permitsEverything?: boolean;
  decide(request: ApprovalRequest): Promise<ApprovalDecision>;
}
interface SkillPreapprovalPort { // R7 / SEP-2640 allowed-tools
  register(sessionId: string, skills: readonly Skill[]): void;
  allows(sessionId: string, call: ToolCall): boolean;
  attributionOf(sessionId: string, call: ToolCall): SkillPreapprovalGrant | undefined;
  clear(sessionId: string): void;
}
interface SkillPreapprovalGrant { readonly skillName: string; readonly entry: string; }
interface EscalationPort { readonly name: string; decide(request: EscalationRequest): Promise<EscalationDecision>; }
interface EventPort { readonly name: string; emit(event: SessionEvent): void; flush?(): Promise<void>; }
interface UserResponder { // @beta
  readonly name: string; cancelPending?(sessionId: string): boolean;
  ask(questions: readonly AskQuestion[], context?: AskContext): Promise<readonly AskAnswer[]>;
}
interface RetrievalPort { // @beta
  readonly name: string; remove?(ids: readonly string[]): number;
  index(doc: RetrievalDoc): void; retainSession?(sessionId: string): void; releaseSession?(sessionId: string): void;
  search(query: string, limit: number, sessionId?: string): readonly RetrievalHit[];
}
```

`UserResponder`、`SandboxAction`、`SandboxDecision` 类型从源码契约模块或保留的公开入口取；
`RetrievalPort` 未开 deep export，只能按结构注入 `config.retrieval`（`{ name, index, search }`）。

### 5.1 宿主接入

[指南与示例](../examples/host-integration/README.md)。

- `CheckpointManager.migrateLegacy(sessionId,label,approved?)`（`/maintenance`）：缺 `approved` 仅预览；原样回传预览才提交，摘要不符或重复确认 `CONFLICT`；不改主历史、不删旧快照。
- `StoragePort.reserveCreation(sessionId,onLost?)`：跨进程互斥、幂等释放；覆盖执行期，丢失即取消；`MemoryStorage` 不跨进程。
- `bindStep`：`execute/reconcile(prompt,signal,key)` 共用键；`reconcile` 返回回执，或确无写入才 `'retry'`；`recover(sessionId,signal)` 无键。业务写入与回执由宿主原子保存，文件回滚不撤销外部效果。

## 6. 错误与取消

```ts
class AttestError extends Error { readonly code: ErrorCodeValue; }        // 基类：稳定码 + 消息
const ErrorCode = { CONFIG_ERROR, MODEL_CALL_ERROR, BUDGET_EXCEEDED, CIRCUIT_OPEN, PERMISSION_DENIED,
  WORKFLOW_CYCLE, WORKFLOW_SPEC, NATIVE_KERNEL_UNAVAILABLE, EGRESS_BLOCKED, MEDIA_FORMAT_ERROR,
  ALREADY_EXISTS, CONFLICT, NOT_CONFIGURED, INTERNAL_ERROR, NOT_SUPPORTED, VERIFICATION_FAILED,
  NETWORK_ERROR, NOT_FOUND, NOT_READY, LIMIT_EXCEEDED, INVALID_ARGUMENT, PATH_OUTSIDE_WORKSPACE,
  SESSION_BUSY, STORAGE_CORRUPT, TIMEOUT, UNKNOWN } as const;
class ModelCallError extends AttestError { status?; retryable; retryAfterMs?; responseBody? }
class BudgetExceededError extends AttestError { limitUsd; spentUsd; model }
```

错误码语义以 `src/contracts/errors/attestError.ts` 注释为准；`UNKNOWN` 是**最后手段**——
新代码必须优先选用语义码，未分类点数受 `errors.unknownSites` 棘轮约束只降不升。

- `AttestError` / `ErrorCode` / 两个子类都在顶层，可 `instanceof` 与按 `code` 分支；新增错误码只追加不改值。
- 调用 `kernel.cancel(reason = 'user', sessionId?)` 时，请传入目标会话标识。省略标识会取消该实例上全部在跑会话。
  用户取消时，等待中的 `runTask` 会拒绝。宿主按 `error.name === 'CancelledError'` 和 `error.reason` 区分取消与故障，
  无需导入内部异常类。已产生的事件仍会保存。`AgentResult.aborted` 只用于回合失控熔断。
- 工具执行超时时，运行时取消本次工具请求，写入 `errorCode: 'timeout'` 的失败结果，模型仍可继续收尾。
  审批或沙箱不可用时，工具不执行，对应结果标记 `policy-denial`。见[端口契约测试](../tests/contract/runtimePortFailures.test.ts)。
- `BudgetExceededError` 之后同一预算下的模型调用继续 fail-closed 阻断，直到预算口径改变；`close()` 先
  `cancelCurrentRun('shutdown')` 再有界 drain（缺省 10s，`drainTimeoutMs` 可调）。

## 7. 回执 / 审计公开 API

```ts
class ReceiptChain {
  static readonly GENESIS: string;                      // 全零创世哈希
  static hashOf(payload: ReceiptPayload): string;        // SHA256(utf8(JCS(payload)))
  constructor(options: { issuerId: string; signer?: ReceiptSigner; anchor?: AnchorPort; now?: () => string;
    retentionDays?: number; previous?: readonly ActionReceipt[]; previousPath?: string;
    persistPath?: string; hotWindow?: number });
  append(request: ReceiptAppendRequest): Promise<ActionReceipt>;
  length(): number; cachedCount(): number; export(): readonly ActionReceipt[];
  tailHash(): string; summary(): ReceiptChainSummary; signSummary(): Promise<SignedReceiptSummary>;
}
class AuditPacks {
  static verify(pack: AuditPack, trustStore?: TrustStore, expected?: AuditPackExpectation | SignedReceiptSummary,
    anchorTrust?: Rfc3161TrustInput): AuditPackVerdict;
  static verifyFile(path: string, issuerId: string, trustStore?: TrustStore,
    expected?: AuditPackExpectation | SignedReceiptSummary, anchorTrust?: Rfc3161TrustInput): AuditArchiveVerdict;
}
class JoseReceiptSigner {
  readonly kid: string; readonly alg: 'EdDSA';
  static create(options: { kid: string; privateKey?: KeyObject | Uint8Array }): Promise<JoseReceiptSigner>;
  publicSpki(): string;                                 // SPKI PEM，登记进信任根
  sign(payloadBytes: Uint8Array): Promise<Uint8Array>;
}
```

读取 `AuditPacks.verify` 的结果时，单看 `ok` 无法确认来源。空包、断链或验签失败都会使 `ok` 为 `false`。
如果没有提供 `trustStore`，结构完整的包仍可能返回 `ok: true`，此时 `signatureChecked` 和 `commitmentChecked` 均为 `false`。
要确认全部回执验签通过，请同时检查 `ok` 和 `signatureChecked`。`compliant` 还要求全部回执的锚定都已验证通过。

要检出尾条丢失，请通过独立可信通道取得 `{ receiptCount, tailHash }` 或签名摘要，作为 `expected` 传入。
使用签名摘要时还需提供 `trustStore`，同时确认 `commitmentChecked` 和 `ok` 为 `true`，才能确认摘要签名有效且与审计包相符。
完整示例见[包外回执复核](../tests/fixtures/sdk-consumer/receipts.mjs)。

`kernel.receipts`（`receipts: false` 时为 `undefined`）：

```js
const handle = kernel.receipts;              // receipts: false 时为 undefined
await handle.flush();                        // 等在途回执入链（导出前必做）
const pack = handle.pack();                  // { issuerId, exportedAt, receipts }
const files = await handle.exportBundle();   // pack.json + trust.json (+ summary.json)
console.log(files.directory, AuditPacks.verify(pack, handle.trustStore()).ok);
```

`AttestKernel` 的三个导出方法（**落盘并返回文件路径**，缺省 `<workspace>/.attestkern/`）：

```ts
exportAuditBundle(sessionIds: readonly string[], directory?: string,
  delivery?: AuditDeliveryOptions,             // 交付编码：gzip / 口令加密 / 分片（manifest + parts）
  reliability?: ReliabilityReport,             // 可选：摘要写入包级 reliability
  options?: { timeline?: boolean }): Promise<AttestKernelAuditBundle>;
exportAat(sessionId: string, directory?: string,
  reliability?: ReliabilityReport): Promise<AttestKernelAatBundle>;  // 先自检 AAT，结论不过即抛
exportDisclosurePack(selections: readonly { sessionId: string; indices: readonly number[] }[],
  directory?: string): Promise<AttestKernelDisclosurePack>;          // 只交选中事件 + 包含证明
```

`exportAuditBundle` / `exportDisclosurePack` 需要回执签名器（`receipts` 未开或 `sign: false` 时抛出可行动
错误）；`exportAat` 只需会话事件。证据类型面在 `/receipts`（`AuditBundles`、`DisclosurePacks`、`AatExporter`）。

## 8. 兼容性

- 只有顶层 SDK 承诺稳定兼容。修改任意公开入口（顶层或具名子路径）的签名时按第 2 节核对快照并记录迁移说明，子路径的变化同样需要按快照差异逐项评审。子路径的过渡安排见第 3 节。
- `pkg.subpaths` 只降不升，深路径闭包为 0；端口只增可选方法（`?`），必选方法属破坏性变更。

### HTTP 操作授权与硬预算

AG-UI 的 `authorize(request, operation)` 按线程判定；MCP 同名回调逐项判定。返回 false 或抛错即拒绝，
非回环监听必须同时配置令牌和该回调；请求头只提供身份输入，宿主验证身份并核对会话归属。
硬预算请求须有正的有限 `maxOutputTokens`；输入估算取现有估算与消息 UTF-8 字节数的较大值，再计工具 schema。
供应商真实计费、隐藏 token、图片和实时价格须由宿主核对；估算不替代供应商账单。

## 9. 自动化、RPC 与文件审计扩展

- `RoutineScheduler`（仓内实现，不再公开导出）用持久化 fencing 租约认领任务，同周期重试复用 `idempotencyKey`、
  每次认领生成不同 `attemptId`。心跳仅续期本次认领且租约编号仍匹配的任务。只有成功回调才提交 `lastRun`。完成写回失败或租约过期但结果未知时
  进入 `reconcileRequired`，**不自动重跑**，宿主必须用 `reconcile()` 对账后才恢复调度。
  调度器按空闲并发槽位认领。相同 scope 和同一回调的后续轮询会合并，空槽可接收新到期任务。
  完成结果及时落盘，`await stop()` 中止并等待本轮收口。续租失败后即使回调正常返回，也需按原尝试对账。
  按 `reconcile(name, { attemptId, ok, failure }, scope)` 绑定原尝试，失败时必须提供摘要。
  待重试或待对账的任务拒绝覆盖定义，未决执行拒绝按名称标记成功或删除。派发后修改定义会更换
  `definitionId`，确认旧尝试只记录旧结论，不为新定义记成功。新定义不继承此前的成功时间、失败次数或终态。
  迁移时先停止旧调度器，再由新版本处理未决记录。
- `EvidenceEnvelopeBuilder` / `EvidenceVerifier`（`/receipts`）固定 in-toto Statement v1 与
  `application/vnd.in-toto+json` DSSE PAE：`subject` 非空且 `sha256` 为 64 位小写 hex，payload 必须
  是 JCS 规范字节并重算 SHA-256，Ed25519 签名字节固定 64；验签回调接收
  `(signerId, bytes, signature)`，每个外部锚都必须带合法时间并经调用方信任根回调验证。
  `sealWithSigner` 通过异步 `EvidenceSignerPort` 把签名留在 agent 信任边界之外；`EvidenceAnchoring.attach`
  对摘要批量去重提交 `TransparencyAnchorPort`，坏/未知回执显式报告且失败不阻断主流程。
  `AuditBundles.verify` 默认要求验证证据签名及锚。`verifyBundle` 用
  `--evidence-verifier=<module.mjs>` 注入受信本地验签/锚验证适配器，并可直接校验独立
  `evidence.json`。校验时 `payload` 与 Statement 必须规范化，摘要为 64 位小写 SHA-256 hex。
- `EvalReleaseGate`（`/eval`）接收每任务重复试验，同时输出并核对 `pass@k` / `pass^k`；均值显著提升
  但可靠性指标回退仍不得 pass。`evaluateReport` / `eval:gate` 还要求 version 2 可复现元数据：
  模型、harness、容器摘要、随机种子、公开集与 held-out 摘要必须分离，候选成本与 p95 不得超预算；
  配对符号检验使用 log 空间精确二项下尾，空样本与非法参数一律 inconclusive。
  `mutation:gate` 在隔离副本应用真实变异并运行守卫测试，存活变异即红。
- `EvalBudgetProfilePolicy`（`/eval`，`eval:budget`）是评测 2.0 之前的**多模型 k≥5 预算档位准入**：
  日常 `smoke` 档单模型冒烟形状合法即放行、永不获得发布准入；发布前 `release` 档必须去重模型数≥2、
  k≥5、评测凭据与预算获批、花费不超预算、held-out 摘要与公开集分离且 64 位小写 hex、容器摘要合法，
  任一缺口即降为 `smoke` 且 `releaseEligible=false`。档位只降不升、未知档位归 smoke、脏输入 fail-closed，
  内核不运行模型也不伪造评测结果；统计强度仍由 `EvalReleaseGate` 负责。
- `McpTaskLoop` / `McpStatelessClient` / `SdkMcpClientAdapter` 将 `AbortSignal` 贯穿
  `tasks/get`、`tasks/update` 与 `tools/call`；取消会摘除 pending、拒绝迟到结果，并在等待任务时
  尽力取消远端任务；`maxWaitMs` / `minPollMs` 越界或已中止的轮询在启动前 fail-closed。
- `RpcProtocolSchema` 默认限制嵌套深度、节点数与数组长度，可通过构造选项显式收紧；
  路径格式拒绝盘符绝对/相对路径、UNC 与 NUL。`RpcClientGenerator` 使用同一上限拒绝循环 schema。
- `AuditLog`（`/receipts`）在跨实例锁内重读链尾；sidecar 写失败不返回成功序号。默认模式下超过
  读取窗口时 `verify().ok` 为 `null`，只表示窗口不可完整校验，不会把未验证前缀报告为健康。
  传 `rotation: true` 启用分段轮转：活动文件超过 `maxReadBytes` 时在锁内封存为 `<path>.NNNNNN.log`，
  写入 `<path>.manifest.json`（段边界与跨段链锚），续链到新的活动文件；`verify()` 按段流式覆盖
  全部分段（峰值内存只保留当前段），`read()` 显式返回完整历史；崩溃中断由清单自动补做封存或补建
  活动文件，旧段损坏/大小不符定位到段与 seq。轮转前先做
  全链校验，坏链 fail-closed 拒绝封存。
- `WitnessPort` / `HmacWitness` / `WitnessQuorumVerifier`（`/receipts`）提供外部见证与三档复核：
  `self-consistent`（仅内部一致）/ `anchored`（有时间锚或部分见证）/ `witnessed`（达到 quorum）。
  见证签发失败返回空数组，绝不伪造；quorum 复核按见证者 id 去重、逐份验签，并强制校验
  `summaryHash` 为 64 位小写 SHA-256 hex 与 `2k−n>f` 的安全阈值；不满足时最高只到 `anchored`。
  `ReceiptPolicy` 的 TSA 见证策略使用同一
  阈值公式，支持 `witnessQuorum.faulty`；非法阈值、超过 `trusts` 规模或不满足 `2k−n>f` 返回
  `WITNESS_QUORUM_UNSAFE`，未达到有效 TSA 签名者数返回 `WITNESS_QUORUM_NOT_MET`。
- `NetworkIsolationCapability` 随 `capabilities().networkIsolation` 输出，区分 `hard-block` /
  `proxy-enforced` / `advisory` / `none`：只有 Linux bwrap/unshare 且 `mode=blocked` 才申报硬阻断，
  代理变量不冒充 OS 强制；宿主用真实 canary 经 `SandboxCapabilityTable.withCanary` 显式升级。
- `DoctorReportBuilder`（仓内实现，不再公开导出）由 `capabilities()` 生成内核自诊断报告（机读 checks + 同源
  人可读摘要），宿主 CLI 只展示，不重复判定。
- `BinomialIntervalEstimator`（`/eval`）给出 pass@1 的固定种子 bootstrap 95% 区间与样本充分性；
  `npm run redteam:check` 对固定红队语料回归 FPR/FNR/bypass 基线。
