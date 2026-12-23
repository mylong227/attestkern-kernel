# 审计与回执（audit-receipts）

## 责任

把动作写入单一签发方的回执链，向收证方提供离线复核材料。

## 不变量

序号连续且绑定前一条载荷。签名、独立摘要与锚定分别核验。审计失败不能静默丢弃。

## 入口

`kernel.receipts` 负责导出。通过 `@attestkern/kernel/receipts` 调用 `ReceiptChain` 与 `AuditPacks.verify`，实现见 `src/kernel/receipts/receiptChain.ts`。

[ReceiptChain](../../src/kernel/receipts/receiptChain.ts) 在创建时固定签发方，在入队时复制动作。载荷由 `EnvelopeSignature.digest` 计算规范摘要，同一摘要用于锚定和下一条的前哈希。v2 签名覆盖含 `alg`、`kid` 和载荷的规范信封，旧版只签载荷。签名或锚定抛错时不推进链尾，锚定端口明确返回空数组时如实记录未锚定。

工具调用和结果先交给回执观察者，再分发到内层端口。回放不重复签发。收尾先等回执队列，再冲刷内层缓冲。同批工具已经执行时，按模型调用顺序记全调用与结果，再同步抛出首次必需观察失败。回执冲刷失败也会上报并释放会话登记。

[审计字段守卫](../../src/kernel/receipts/auditChainFieldGuard.ts)同时服务于审计日志和[遥测链](../../src/kernel/governance/telemetry/jsonlRuntimeTelemetry.ts)。[策略验签](../../src/kernel/governance/wasmPolicyEvaluator.ts)由治理入口绑定，策略适配器先检查形状和字节摘要，验签通过才执行。事件树和污点承诺共用[根哈希计算](../../src/foundation/merkleTree.ts)，各自保留叶子编码。

## 配置

启动时传入 `receipts`。导出前等待 `flush()`。复核方显式提供信任根和独立取得的摘要，不能单看 `ok` 判断来源。

## 测试

核对并发序号、断链、尾条缺失和来源未证实的报告。

```sh
npm test -- tests/contract/receiptSummary.test.ts tests/contract/receiptTamper.test.ts tests/property/receiptsConcurrency.property.test.ts tests/contract/receiptSignatureV2.test.ts tests/coverage/wave6/core/bootstrapEventPorts.coverage.test.ts tests/unit/agentSessionResourceCleanup.test.ts
```
