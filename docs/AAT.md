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
import { AatExporter, ConformalAatVerifier } from '@omniharness/kernel/receipts';

const structural = AatExporter.verify(records, { requirePrincipal: true });
const conformal = ConformalAatVerifier.verify(records); // M47：用包内校准单元重算阈值
if (!structural.ok || !conformal.ok) console.error([...structural.problems, ...conformal.problems]);
```

## 4. 字段映射

| 内核事件 | AAT `action_type` | `record_phase` | 关键字段 |
| --- | --- | --- | --- |
| `session_meta` | `lifecycle` | `pre_execution` | `event=session_start`, `config_hash` |
| `audit.kind=policy_snapshot` | `lifecycle` | `pre_execution` | `event=configuration_change`, `snapshot_hash`, `rules` |
| `audit.kind=decision` | `decision` | `pre_execution` | `decision_id`, `tool_name`, `request_digest`, `policy_ref`, `result` |
| `audit.kind=approval` | `escalation` | `pre_execution` | `approval_id`, `phase`, `result`, `by` |
| `audit.kind=delegation` | `delegation` | `pre_execution` | `parent_agent_id`, `child_agent_id`, `scope_digest` |
| `calibration_units`（sidecar 事件） | `lifecycle` | `pre_execution` | `event=calibration_units`, `snapshot_id`, `base_snapshot_id`, `mode`, `units_by_class` / `appended_by_class` |
| `audit.kind=calibration_snapshot` | `lifecycle` | `pre_execution` | `event=calibration_snapshot`, `snapshot_id`, `effect_class`, `alpha`, `min_calibration`, `digest`, `global_digest`, `threshold`, `unit_count` |
| `tool_call` | `tool_call` | `pre_execution` | `tool_name`, `parameters_hash`, `authorization_record_id` |
| `tool_result` | `tool_response` | `post_execution` | `response_hash`, `parent_call_id` |
| `question` | `escalation` | `pre_execution` | `questions` |
| `rollback` | `lifecycle` | `post_execution` | `event=rollback`, `ok`, `note` |
| 导出时追加 | `lifecycle` | `post_execution` | `event=session_end`, `session_hash`, `record_count` |

> **生产者现状**：`decision` / `policy_snapshot` / `context_taint` / `delegation` / `approval` /
> `heartbeat` 均由内核自动写入；`approval` 由 `ToolGate` 观测器产生（请求/回答两相），
> `heartbeat` 每个工具批次写一条；`calibration_snapshot` 仅在 M45 共形放行**实际发生**时
> 由 `StepToolExecutor` 写入（先快照、后 decision）。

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

## 6. 共形放行证据（M47）

M45 的统计放行（校准充分且风险分低于共形阈值）会留下三类证据：

```text
calibration_units（sidecar 事件，不进审计链）
  full : { event, snapshot_id, base_snapshot_id: null, mode: 'full',
           units_by_class: { READ_ONLY[], STATE_MUTATING[], PRIVILEGED_ACTUATE[] } }
  delta: { event, snapshot_id, base_snapshot_id, mode: 'delta',
           appended_by_class: { <class>: [...] } }
audit.calibration_snapshot（小元数据）
  { snapshot_id, effect_class, alpha, min_calibration, unit_count,
    digest, global_digest, threshold }
audit.decision (evaluator_id = tool-gate+conformal)
  { tool_name, conformal: { alpha, threshold, risk_score, effect_class,
      calibration_digest, class_digest, calibration_snapshot_id, unit_count,
      risk_features: { tool_name, arg_keys, intent_kind, intent_risk, mutating },
      risk_model_digest } }
```

- **为什么单元进 sidecar**：审计链每回合会被 `AuditRecorder.fromSink` 逐条重算；
  内联大数组会让长会话的每回合成本随「快照数 × 单元数」增长。现在链上只有小元数据，
  单元走 sidecar（首个全量 + 后续按类增量），总字节 O(基线 + 观测数)。
- `conformal` 块只描述**审批层**的放行依据；最终结果仍看 `outcome`。若审批层被统计放行、
  随后沙箱/计划/污点拒绝，决策记录仍是 `denied` + 保留 `conformal` 块（如实记录两层语义）。
  共形放行的 `evaluator_id` 记为 `tool-gate+conformal`——表示**审批层**由共形装饰器放行，
  不是「最终执行也必然放行」；最终拒绝来源仍看 `result` / 工具结果。
- **快照 id** = `SHA-256(JCS({effectClass, alpha, minCalibration, units, globalDigest}))`；
  **单类摘要** = `SHA-256(JCS(该类 units))`；`global_digest` = 三类按固定类序拼接后的
  `SHA-256(JCS(allUnits))`——两者都可由 sidecar 单元重算。
- **离线复核**：`ConformalAatVerifier.verify(records)` 先按 `base_snapshot_id` 还原
  `units_by_class`，再重算单类/全类摘要、用
  `ConformalRiskCalibrator.threshold(classUnits, alpha, minCalibration)` 重算 τ̂，
  并用 `ToolRiskScorer.scoreOf(risk_features)` 重算 riskScore（同时比对
  `risk_model_digest`）。问题码：
  `CONFORMAL_FIELD_INVALID` / `CONFORMAL_SNAPSHOT_MISSING` / `CONFORMAL_SNAPSHOT_MISMATCH` /
  `CONFORMAL_UNITS_MISSING` / `CONFORMAL_UNITS_INVALID` / `CONFORMAL_DIGEST_MISMATCH` /
  `CONFORMAL_THRESHOLD_MISMATCH` / `CONFORMAL_RISK_ABOVE_THRESHOLD` /
  `CONFORMAL_RISK_SCORE_MISMATCH` / `CONFORMAL_RISK_MODEL_MISMATCH`。
- **导出**：`AatExporter.build` 缺省携带 sidecar 单元（包自足）；
  `includeCalibrationUnits: false` 省略 sidecar（仅结构导出；复核器报 `CONFORMAL_UNITS_MISSING`）。
  `kernel.exportAat` 恒携带单元并同时跑结构复核与共形复核，任一失败即拒绝落盘。
- **边界**：保证仍是可交换性下的边际联合率；原始 args 不进 AAT，记录的是风险分实际使用的
  特征向量（`requestDigest` 仍绑定 args）；权重变更后旧证据报
  `CONFORMAL_RISK_MODEL_MISMATCH`（fail-closed）；sidecar 体积随观测数线性增长，单包有上限。

## 7. 诚实边界
**证明**：记录在执行前存在、链未被改、决策绑定策略快照、动作可回指决策；
共形放行的阈值可由包内校准单元离线重算（M47）。

**不证明**：

- 模型输出为真；数据本身可信；
- 签发方没有整体重写历史（无外部 witness 时）；
- 闭源模型的「决策可复现」（AAT -09 §13 需要权重/分词器/引擎/数值环境摘要）；
- 后量子签名、硬件证明、tombstone 内容擦除（本实现未做，字段保留但不伪造；见 [RESIDUAL.md](RESIDUAL.md) N5）；
- 共形放行的**可交换性前提**本身（M47 只让阈值可复算；分布漂移仍可削弱保证）。

这些边界与 `docs/RECEIPTS.md` 的「可审计不等于内容为真」同一口径；不要把 AAT 导出当成
「合规认证」——它只是**可复核的证据格式**，合规定性仍需组织与外部审计。
