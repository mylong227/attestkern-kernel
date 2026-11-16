# 记忆治理与可靠性回执（Memory Governance / Reliability Report）

> **状态**：`@beta`；记忆治理是**可显式调用**的纯逻辑（不改变 `remember()` 默认行为），
> 墓碑已接入 `FileLongTermMemory.recall`；可靠性报告可签名/离线复核。
> **判据**：`tests/unit/memoryGovernance.test.ts` + `tests/unit/reliabilityReport.test.ts`。

## 1. 记忆治理

### 1.1 来源证据（provenance）

```ts
MemoryFact.provenance = {
  sourceEventIds: string[],          // 来源事件（旧事实可为空）
  contentHash: string,               // SHA-256(trim(text))，去重/篡改检测
  sourceTrust: 'user' | 'tool' | 'consolidated',
}
```

`MemoryGovernance.provenanceOf({text, sourceEventIds, sourceTrust})` 生成；字段可选，
旧事实零迁移（缺省视为未治理，不伪造）。

### 1.2 写入准入

```ts
MemoryGovernance.admit(fact, existing) -> { ok, reason? }
```

四类拒绝（保守下限，不做语义事实校验）：

| reason | 条件 |
| --- | --- |
| `empty` | 文本 trim 后为空 |
| `importance` | 非 1..5 的有限数 |
| `duplicate` | 与未墓碑事实的 `contentHash` 相同 |
| `injection` | `PromptInjectionGuard` 在 `memory` 信任档判定为注入 |

**自动接线**：`FileLongTermMemory` 的 `governance` 选项（或 `OMNI_MEMORY_GOVERNANCE=1`）开启后，
`remember()` 自动补 provenance 并调用 `admit`；**默认开启**（`governance:false` 或
`OMNI_MEMORY_GOVERNANCE=0` 关闭）。

### 1.3 墓碑

```ts
memory.tombstone(id, 'user-request');
```

- 写入 `tombstonedAt` / `tombstoneReason`；`recall` 跳过墓碑事实；
- `all()` / `get()` 仍可见（供审计/管理），**不是物理删除**；
- 跨重启持久（整文件原子重写）；物理删除仍用 `delete(id)`。

## 2. 可靠性回执

```ts
const report = ReliabilityReports.build({
  runs,                                   // AbRun[]（ok/tokens/wallMs）
  injection: { recall, falsePositiveRate, sampleSize },
  memory: { recallAtK, mrr, sampleSize },
  failureTaxonomy: { assertion: 1 },
});
const signed = await ReliabilityReports.sign(report, signer);
ReliabilityReports.verify(signed, trustStore);   // ok / SIGNATURE_INVALID / UNPROVEN_ORIGIN
```

报告字段：`sampleSize` / `passAt1` / `passAtK` / `passAllK` / `tokens` / `wallMs` /
`tokensPerSolved` / 可选 `injection` / `memory` / `failureTaxonomy`；签名走与审计包同一
`EnvelopeSignature`（JCS + Ed25519/ES256 + TrustStore）。

**诚实边界**：只汇总传入的 run；样本小就写小，不补零/不外推；`pass^k` 是「k 次全成功」，
不是「平均成功率」；签名只证明报告未被改，不证明 run 本身没有作弊。

## 3. 自动接线（M43）

- `FileLongTermMemory` 新增 `governance` 选项（或 `OMNI_MEMORY_GOVERNANCE=1`）：
  - `remember()` 自动补 provenance（`contentHash` + sourceTrust），**默认开启**；
  - 自动调用 `MemoryGovernance.admit`，空文本/非法重要度/重复/注入直接抛
    `MEMORY_REJECTED: <reason>`（fail-closed）。
- `ReliabilityReports.summaryForAat(report)` 生成 AAT/审计包摘要；
  `kernel.exportAat(sessionId, directory?, report)` 追加 `reliability_report` lifecycle 记录；
  `kernel.exportAuditBundle(sessionIds, directory?, delivery?, report)` 写入包级
  `reliability`（两者都由 `AuditBundles.verify` / `AatExporter.verify` 覆盖）。
- 判据：`memoryGovernance.test.ts`（自动 provenance/重复/注入）+ `auditWiring.test.ts`
  （AAT 含 reliability_report）+ `auditBundle.test.ts`（包级摘要可复核）。

## 4. 未完成

- （无内核侧未完成项。）召回质量回归门禁不做的裁决见 `RESIDUAL.md` N10：
  mock 池对 BM25 饱和无区分度，真实门禁需数据集/凭据（并入 RESIDUAL R1）。
  （2026-11-17 校对注：本节旧表述「未并入本报告」与 N10 裁决冲突，已对齐。）
