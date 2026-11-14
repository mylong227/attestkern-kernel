# 研究底稿：Proof-Carrying Execution（执行证书，2026-11）

> 目标：在不增加顶层公开面、不引入第三方依赖的前提下，给「一次 agent 运行」提供
> **离线可复核的完整性证明**——这是本仓「可审计」护城河从「动作级回执」走向
> 「运行级证明」的一步。
>
> 实现：[src/kernel/receipts/eventMerkle.ts](../src/kernel/receipts/eventMerkle.ts) ·
> [executionCertificate.ts](../src/kernel/receipts/executionCertificate.ts)
> 判据：`tests/contract/executionCertificate.test.ts` + `tests/property/merkleCertificate.property.test.ts`

---

## 1. 问题（为什么回执链还不够）

现有 M5 回执链证明「每个动作被签发方记录、按 seq 线性链接、可离线验签」。但收证方
拿到一份事件流时，仍然无法仅凭回执回答：

| 问题 | 回执链能回答吗 | 原因 |
| ---- | -------------- | ---- |
| 事件流是否完整（中间/尾部被删） | ❌ | 回执链只覆盖**动作**，不覆盖模型消息/系统事件；尾部删除对链自体不可见 |
| 事件顺序是否签发时顺序 | ❌ | 回执 seq 与事件 seq 没有密码学绑定 |
| 某条事件是否属于这次运行 | ❌ | 没有「事件集合」的承诺 |
| 工具面是否就是这次暴露的那组 | ❌ | 回执只记被调用的工具 |

**威胁模型**：持有存储写权限的攻击者（或事后篡改者）可以改/删/换序事件，再重放
一份自洽的日志；也能只伪造一边（事件流或回执链）。我们要让「两边都被改且互相自洽」
成为不可能，除非能同时伪造哈希与签名。

**不在威胁模型内**：签发方整体重写一份全新的自洽历史（无外部 witness 时不可检）；
模型/工具输出内容本身的真实性（由审批、沙箱、外部锚定承担）。

---

## 2. 构造（数学定义）

设事件 `e_i`（i=0..n−1），`JCS` 为 RFC 8785 规范化：

```text
leaf_i   = SHA256( 0x00 ‖ UTF8(JCS(normalize(e_i))) )
node(l,r) = SHA256( 0x01 ‖ bytes(l) ‖ bytes(r) )
root      = Merkle(leaf_0 … leaf_{n−1})   // 奇数节点直接上提（RFC 6962 风格）
emptyRoot = SHA256(0x00)
```

证书：

```text
cert = {
  version: 1,
  sessionId,
  eventCount: n,
  eventRoot: root,
  receipt?: { issuerId, receiptCount, tailHash },   // M10 的链尾摘要
  toolSurfaceDigest?,                                // JCS(sorted tool defs) 的 SHA256
  issuedAt
}
signature = Sign_signer( JCS(cert) )                 // 与回执同一 Ed25519/ES256 口径
```

复核：重算 `root`/`n`/`sessionId`；若有回执绑定则与期望 `{issuerId, receiptCount,
tailHash}` 比对；有信任根则验签；否则如实标 `UNPROVEN_ORIGIN`。

包含证明：`proof = (index, n, siblings[], root)`，按同一树形从叶子重算根；
可在**不交出整份日志**的情况下证明「事件 e 属于该证书」。

---

## 3. 安全论证（非形式化，但可复核）

1. **抗篡改**：改任一事件 ⇒ 该叶子变 ⇒ 根变（碰撞抵抗假设）。删/插 ⇒ 条数或根变。
2. **抗换序**：Merkle 树对叶子顺序敏感；交换任意两个不同叶子会改变某一层的左右次序。
3. **抗根歧义**：叶子/内部域分离 + 奇数上提 + 显式 `eventCount`，避免「复制末项」
   导致的不同条数同根（CVE-2012-2459 同类）。
4. **与回执链互相咬合**：证书绑定 `tailHash`；攻击者要伪造「事件流 + 回执链」必须
   同时伪造事件哈希与回执签名（或拿到签发私钥）。
5. **包含证明不可跨证书复用**：证明含 `root`/`n`，且校验 `sessionId`；换证书即失败。

**没有证明的**：JCS 的全称正确性（有 RFC 向量 + 属性测试）、抗量子、witness cosign、
时间戳可信性。

---

## 4. 实验（先测，再定是否值得进核心）

方法：构造 10,000 条合成事件（80/600/1024 字符混合），测：
1. `buildEventMerkle` 耗时与内存；
2. `buildExecutionCertificate` 耗时；
3. 单条 `proveEventInclusion` 与 `verifyInclusion` 耗时；
4. 篡改矩阵（改内容/删中间/删尾/换序/跨会话/换回执尾）是否全部检出。

结果（Node v22，本机 10,000 条合成事件，median of 5/100；脚本
[scripts/bench/certificate.mjs](../scripts/bench/certificate.mjs)）：

| 操作 | 实测 | 结论 |
| ---- | ---- | ---- |
| `buildEventMerkle`（10k） | ~0.9 s | 一次性成本；约等于一次模型调用的零头，运行结束时付一次 |
| `buildExecutionCertificate`（10k） | ~0.8 s | 独立重算一次 Merkle（可优化为复用，见 §7） |
| 包含证明（缓存叶子，单条） | ~86 ms | 仍偏高（每层重建数组）；可优化为缓存层级 |
| 验证包含证明（单条） | ~0.5 ms | 可批量离线复核 |
| 篡改矩阵 | 5/5 检出 + 回执尾绑定 | 改内容/删中间/删尾/换序/跨会话全部返回对应问题码 |
| 空流 | 固定根 + `eventCount:0` | 不产生歧义 |

> 诚实结论：**10k 事件 ~1.7s 的签发成本**不是零成本；它换来的是运行级离线可复核。
> 对长会话，这个成本应只在「导出审计包」时付，而不是每步付（本实现由宿主显式调用）。
> 优化路径：`buildEventMerkle` 返回层级缓存、证书复用已算根，可把 proof 降到亚毫秒级。

---

## 5. 结论与取舍

- **采纳**：执行证书进 `@omniharness/kernel/receipts` 子路径（不占顶层 60 符号），
  作为「运行级可审计」的标准件；默认不自动签发（宿主决定），零配置零开销。
- **不做**：witness 网络 / Rekor 式公共透明日志 / 时间戳服务（需要外部信任根与运维，
  超出内核边界）；这些留作后续「把证书发布到外部锚点」的集成点。
- **与 M5 的关系**：回执链是「动作级签名链」，证书是「事件流完整性 + 链尾绑定」；
  两者互补，不替代。

---

## 6. 复现

```bash
npm run build
node scripts/bench/certificate.mjs   # 可选：10k 事件开销
npx vitest run tests/contract/executionCertificate.test.ts tests/property/merkleCertificate.property.test.ts
```

---

## 7. 后续研究问题（明确未解）

1. **外部 witness**：如何在不引入运维负担的前提下，让第三方 cosign 证书根（透明日志）；
2. **选择性披露**：包含证明已支持单事件，但「只披露一个子集且不泄露其余」需要
   Merkle 承诺 + 零知识/范围证明；
3. **跨运行链接**：多次运行之间的因果链（run graph）如何绑定；
4. **形式化**：对 `root` 的碰撞抵抗与包含证明可靠性做 TLA+/Coq 级别证明（当前仅论证）。

---

## 8. 延伸：执行图谱系（M15，已实现）

单次运行证书解决「这一份事件流是否完整」。多智能体场景还需要回答「这次运行是不是
另一次运行委派出来的」——否则子代理历史可以被挪到任意父会话名下，或凭空多出一个子运行。

构造：

```text
graph = { nodes: [{ sessionId, certificate }], edges: [{ parent, child, delegationEventHash? }] }
signature = Sign(JCS(graph))
```

复核（离线）：

1. 逐节点用事件流重算证书（完整/顺序/条数/回执绑定）；
2. 每条边的 `delegationEventHash` 必须命中父事件流中的真实事件，且该事件 payload 提到子会话；
3. 结构必须是**单根树**：无环（Kahn）、每个子节点恰一个父、恰好一个根；
4. 图签名凭信任根验签；无信任根如实标 `UNPROVEN_ORIGIN`。

诚实边界：边由宿主显式声明（内核不猜 payload 形状）；不给 `delegationEventHash` 时，
边只能靠图签名保证完整性，不能锚定到具体事件；无 witness 时签发方仍可重写整张图。

实现：[executionGraph.ts](../src/kernel/receipts/executionGraph.ts)；判据
`tests/contract/executionGraph.test.ts` + `tests/property/executionGraph.property.test.ts`。

---

## 9. 交付形态：审计包（M16，已实现）

M14/M15 是零件；收证方真正需要的是**一个文件**。审计包把以下内容打进一份 JSON：

```text
bundle = {
  version: 1, exportedAt,
  sessions: [{ sessionId, events, certificate, receipts? }],
  graph?
}
signature = Sign(JCS(bundle))   // 可选整包签名
```

`verifyAuditBundle` 一次完成四层复核：

1. 事件流 ↔ 执行证书（完整/顺序/条数/会话）；
2. 回执链 ↔ 证书链尾绑定（条数/尾哈希 + 可选验签）；
3. 执行图（节点证书/委派锚定/单根无环/图签名）；
4. 整包签名（无信任根如实标 `UNPROVEN_ORIGIN`）。

命令行：`node scripts/verifyBundle.mjs bundle.json trust.json`（零出网）。
实现：[auditBundle.ts](../src/kernel/receipts/auditBundle.ts)；判据
`tests/contract/auditBundle.test.ts`。

**取舍**：当时未实现压缩/加密/分片传输；大包（10k+ 事件）体积可达数十 MB，适合归档/取证，
不适合每步传输。`auditBundleDigest` 可先行公告，包体后补。
> **后续闭合（M20）**：审计交付已补 gzip / 口令加密 / 分片（`AuditDelivery` + `verifyBundle.mjs`），
> 见 [RECEIPTS.md](RECEIPTS.md) §1.5；本节保留当时取舍。
