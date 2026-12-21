# 审计与回执（audit-receipts）

## 责任

把动作写入单一签发方的回执链，向收证方提供离线复核材料。

## 不变量

序号连续且绑定前一条载荷。签名、独立摘要与锚定分别核验。审计失败不能静默丢弃。

## 入口

`kernel.receipts` 负责导出。通过 `@attestkern/kernel/receipts` 调用 `ReceiptChain` 与 `AuditPacks.verify`，实现见 `src/kernel/receipts/receiptChain.ts`。

## 配置

启动时传入 `receipts`。导出前等待 `flush()`。复核方显式提供信任根和独立取得的摘要，不能单看 `ok` 判断来源。

## 测试

核对并发序号、断链、尾条缺失和来源未证实的报告。

```sh
npm test -- tests/contract/receiptSummary.test.ts tests/contract/receiptTamper.test.ts tests/property/receiptsConcurrency.property.test.ts
```
