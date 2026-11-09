# AAT 决策级审计（Agent Audit Trail 子集）

> **状态**：`@beta`；实现 IETF `draft-sharif-agent-audit-trail-09` 的**可实现子集**，
> 不是完整一致性声明。草案是个人稿、未获 IETF 背书，字段可能变化。
> **判据**：`tests/unit/auditAat.test.ts`（链/导出/篡改矩阵）+
> `tests/contract/auditWiring.test.ts`（一次接入的执行前决策记录 + `exportAat`）。

## 1. 为什么需要

回执链回答「动作被签发过」，执行证书回答「事件流完整」；但监管/采购要问的第三个问题是：

> **这个动作在执行前，是否被允许？依据哪一版规则？谁授权的？**

原事件流只有 `tool_call` / `tool_result`，没有「门禁裁决」这条事实。AAT 子集补的正是这一层：

```text
session_meta (genesis) → policy_snapshot → decision(pre) → tool_call(pre)
                       → tool_response(post) → … → session_end(session_hash)
```

- `decision` 写在工具执行**之前**；拒绝/升级也必须是 `pre_execution`；
- `policy_snapshot` 把审批 / 沙箱 / RBAC / 注入护栏 / 意图策略 / 记忆信任档 / 计划模式
  / 工具面收敛成一个 `snapshotHash`；决策记录绑定该哈希；
- 每条记录带 `prevHash`（前一条记录的 JCS SHA-256），形成独立于回执链的审计链；
- `exportAat` 产出 `aat.json` + `digest.txt`，`AatExporter.verify` 可离线复核。

## 2. 默认与开关

| 入口 | 默认 | 说明 |
| --- | --- | --- |
| `Agent` 直接构造 | **关** | 库级零行为变更；`config.auditRecords: true` 开启 |
| `OmniKernel.create()` | **开** | 一次接入的审计姿势；`config: { auditRecords: false }` 关闭 |
| `config.auditPrincipal` | 未设 | AAT `principal` 来源；未设时导出不强制 principal（`verify` 可显式 `requirePrincipal`） |

开启后，每回合开场追加一条 `policy_snapshot` 审计记录；每次工具门禁裁决追加一条
`decision` 审计记录。两者都是 `audit` 事件（追加式、不投影进模型上下文、不进检索索引）。

## 3. 导出

```ts
const kernel = await OmniKernel.create({
  workspaceRoot: process.cwd(),
  model,
  config: { auditPrincipal: 'user:alice' },
});

const result = await kernel.runTask('把端口改成 8787');
const aat = await kernel.exportAat(result.sessionId);
// aat.aatPath      → <workspace>/.omniharness/aat/<sessionId>/aat.json
// aat.digestPath   → digest.txt（JCS SHA-256）
// aat.verdict.ok   → 复核结论（坏证据不会落盘：exportAat 在复核失败时抛错）
```

离线复核：

```ts
import { AatExporter } from '@omniharness/kernel/receipts';

const verdict = AatExporter.verify(records, { requirePrincipal: true });
if (!verdict.ok) console.error(verdict.problems);
```

## 4. 字段映射

| 内核事件 | AAT `action_type` | `record_phase` | 关键字段 |
| --- | --- | --- | --- |
| `session_meta` | `lifecycle` | `pre_execution` | `event=session_start`, `config_hash` |
| `audit.kind=policy_snapshot` | `lifecycle` | `pre_execution` | `event=configuration_change`, `snapshot_hash`, `rules` |
| `audit.kind=decision` | `decision` | `pre_execution` | `decision_id`, `tool_name`, `request_digest`, `policy_ref`, `result` |
| `audit.kind=approval` | `escalation` | `pre_execution` | `approval_id`, `phase`, `result`, `by` |
| `audit.kind=delegation` | `delegation` | `pre_execution` | `parent_agent_id`, `child_agent_id`, `scope_digest` |
| `tool_call` | `tool_call` | `pre_execution` | `tool_name`, `parameters_hash`, `authorization_record_id` |
| `tool_result` | `tool_response` | `post_execution` | `response_hash`, `parent_call_id` |
| `question` | `escalation` | `pre_execution` | `questions` |
| `rollback` | `lifecycle` | `post_execution` | `event=rollback`, `ok`, `note` |
| 导出时追加 | `lifecycle` | `post_execution` | `event=session_end`, `session_hash`, `record_count` |

> **生产者现状**：`decision` / `policy_snapshot` / `context_taint` / `delegation` 由内核自动写入；
> `approval` / `heartbeat` 的**导出映射已实现**，但内核当前不自动产生这两类记录——宿主可直接用
> `AuditRecorder.append({kind:'approval'|'heartbeat', ...})` 补齐，`AatExporter` 会按上表投影。

## 5. 单次授权（AAT §6.4）

`decision` 为 `allow` 时，`StepToolExecutor` 先向 `AuthorizationLedger` 签发令牌，再在**执行前**
`consume`；`consume` 成功才继续 CTA/执行：

```text
issue(auth:dec:<callId>, requestDigest, snapshotHash, validUntil)   ← 执行前
consume(auth:dec:<callId>, requestDigest, snapshotHash)             ← 执行前，落 usedAt
tool_call / tool_result                                              ← 只有 consume 通过才发生
```

- 台账：`<workspace>/.omniharness/audit/authorizations/<session>.jsonl`（0600，append-only）；
  构造时重放并校验，坏行/重复 issue/悬空 consume 都 fail-closed。
- 失败码：`UNKNOWN` / `REUSED` / `EXPIRED` / `NOT_YET_VALID` / `REQUEST_MISMATCH` /
  `SNAPSHOT_MISMATCH`；任一失败 → `policy-denial` + 配对 `tool_result`（模型可见原因）。
- AAT 导出：`decision.action_detail.authorization_id`；同一 `authorization_id` 出现在两条决策时，
  `AatExporter.verify` 报 `AUTHORIZATION_REUSED`。
- 诚实边界：令牌防的是「同一授权被重放/重复执行」；它不防「签发方整体重写台账」，
  后者需要外部 witness/锚定；台账文件本身可被有写权限者篡改，审计证据仍以回执链/证书为准。

## 6. 诚实边界
**证明**：记录在执行前存在、链未被改、决策绑定策略快照、动作可回指决策。

**不证明**：

- 模型输出为真；数据本身可信；
- 签发方没有整体重写历史（无外部 witness 时）；
- 闭源模型的「决策可复现」（AAT -09 §13 需要权重/分词器/引擎/数值环境摘要）；
- 后量子签名、硬件证明、tombstone 内容擦除（本实现未做，字段保留但不伪造）。

这些边界与 `docs/RECEIPTS.md` 的「可审计不等于内容为真」同一口径；不要把 AAT 导出当成
「合规认证」——它只是**可复核的证据格式**，合规定性仍需组织与外部审计。
