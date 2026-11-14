# 可衰减委托链（Delegation Chain）

> **状态**：`@beta`，库级能力（`@omniharness/kernel/receipts`）。实现 WIMSE
> `draft-asor-wimse-agent-delegation-chain` 的可实现子集：父 → 子委托时 scope 必须收窄、
> 主体不变、过期不晚于父、深度不超限，整链可离线验签。
> **判据**：`tests/unit/delegationChain.test.ts`。
> **接线状态**：已接入 `SubagentRunner` 的工具执行门禁（M42/M43，见 §5）；
> 未接的是宿主侧信任根分发与完整 OAuth/WIMSE（§7），已登记 [RESIDUAL.md](RESIDUAL.md) H3/N7。

## 1. 令牌

```ts
DelegationToken = {
  v: 1, tokenId, issuerId, principal, agentId,
  parentTokenHash: string | null,   // 根为 null
  depth, maxDepth,
  authority: { scopes: string[], maxCalls?: number },
  issuedAt, expiresAt,
  signature: { alg: 'Ed25519', kid, sig },   // JCS(unsigned) 签名
}
```

- `principal`：授权主体（人/组织）；**整条链必须不变**。
- `parentTokenHash = SHA-256(JCS(parent without signature))`，逐跳绑定。
- `depth` 根 0、逐跳 +1；`maxDepth` 由根设定。
- `authority.scopes`：工具名 / `*` / 尾部通配（`read_*`）。

## 2. 签发与衰减

```ts
const root = DelegationChain.issueRoot({
  principal: 'user:alice',
  agentId: 'agent-root',
  scopes: ['read_*', 'write_file'],
  maxDepth: 3,
  maxCalls: 10,
  ttlSeconds: 300,
  signer: rootIdentity,
});

const child = DelegationChain.attenuate(root, {
  agentId: 'agent-child',
  scopes: ['read_file'],      // ⊆ 父；读写通配不再出现
  maxCalls: 5,                 // ≤ 父
  ttlSeconds: 100,             // 过期 ≤ 父
  parentSigner: rootIdentity,
  childSigner: childIdentity,
});
```

`attenuate` fail-closed 拒绝：父验签失败、scope 升级、过期晚于父、深度超限、调用预算升级。

## 3. 复核

```ts
DelegationChain.verify(token, signer, { now });          // 单令牌
DelegationChain.verifyChain([root, child, grand], [rootId, childId, grandId], { now });
```

`verifyChain` 逐跳检查：

- 根 `parentTokenHash === null` 且 `depth === 0`；
- 子 `parentTokenHash` 命中父内容哈希；
- `principal` 不变；
- 子 scopes ⊆ 父 scopes（`*` / 尾部通配按前缀覆盖）；
- 子 `expiresAt` ≤ 父；`depth === parent.depth + 1`；
- 子 `maxCalls` ≤ 父；
- 每跳签名验签。

问题码：`MISSING_FIELD` / `SIGNATURE_INVALID` / `EXPIRED` / `NOT_YET_VALID` /
`DEPTH_EXCEEDED` / `PARENT_HASH_MISMATCH` / `PRINCIPAL_MISMATCH` / `SCOPE_ESCALATION` /
`EXPIRY_ESCALATION` / `CALL_BUDGET_ESCALATION`。

## 4. 与 AAT 的关系

AAT 的 `delegation` 记录可携带 `parent_agent_id` / `child_agent_id` / `scope_digest`；
本模块提供的是**令牌链**（密码学衰减证明），AAT 记录是**审计投影**。两者互补：
令牌证明「子权限 ⊆ 父权限」，AAT 证明「这次委派被记录」。

## 5. 接线与边界

**已接线**（M42/M43）：

- `config.delegation`（`OmniHarnessConfig` / `OmniKernel.create`）→ `Agent` 把 token 放进
  `ToolContext.delegation`；`StepToolExecutor` 执行前做 **验签 + 有效期 + scope + maxCalls**：
  - `delegationSigner` 存在时 `DelegationChain.verify` 失败即 `tool.delegation.invalid`；
  - `call.name ⊆ authority.scopes` 不成立即 `tool.delegation.denied`；
  - `maxCalls` 由 `Agent` 的 `DelegationUsage` 运行时扣减，超限即 `tool.delegation.exhausted`。
- `SubagentRequest.delegation` → `SubagentRunner` → 子代 `ResolvedConfig.delegation` →
  子代 `ToolContext`，因此子代理执行工具时同样受 scope/预算约束。
- **自动签发**：`SubagentRunner` 在无显式 token 且配置了 `delegationSigner` 时自动签发：
  - 有父令牌 → `attenuate`（scope 自动裁到父交集）；
  - 无父令牌 → `issueRoot`（scope = 子代工具视图，principal = `delegationPrincipal` 或 `local`）。
- 判据：`tests/contract/delegationWiring.test.ts`（scope 拒绝 + maxCalls 扣减）。

**跨 issuer 与吊销**：

- `DelegationTrustStore`（kid → verifier）支持父子不同 issuer；`DelegationChain.verifyWithTrust`
  / `verifyChainWithTrust` 在信任根缺失时报 `UNTRUSTED_ISSUER`。
- `DelegationRevocationPort`（tokenId → revoked）在执行期/链复核时生效，报 `REVOKED`。
- 接入：`config.delegationTrust` / `delegationRevocations` → `ToolContext`；
  `SubagentRunner` 在配置 `delegationTrust` 时用 `parentTrust` 衰减，子签名者可不同。
- `DelegationTrustRegistry`（内置）实现信任根 + 吊销表：`register` / `revoke` /
  `unregister` / `unrevoke`；`save(path)` / `load(path)` 提供 JSON 快照跨进程加载；
  `verifyWithTrust(token, registry)` 可直接消费。
- 判据：`delegationChain.test.ts` 的跨 issuer/吊销/registry/save-load 用例。

**仍保留**：

- 信任根文件的分发渠道（谁把快照送到哪台机器）由宿主决定；
- 子令牌预算共享见 §6（已实现共享 `DelegationUsage`）。

## 6. 共享调用预算（M44）

- `DelegationUsage` 可经 `config.delegationUsage` / `SubagentRequest.delegationUsage` 传入；
  `Agent` 优先复用该对象（父子消耗同一计数器），否则按 token `maxCalls` 新建。
- `subagent` 工具把父 `ToolContext.delegationUsage` 透传给 `SubagentRunner`；
  子代 `Agent` 不再新建计数器 ⇒ 父/子合计受同一个 `maxCalls` 约束。
- 判据：`delegationChain.test.ts` 的共享预算用例；`delegationWiring.test.ts` 的 maxCalls 用例。

## 7. 诚实边界

- 委托不是完整 OAuth/WIMSE（无 `par_hash`/DPoP/授权服务器）。
- 内置 `DelegationTrustRegistry` 提供进程内信任根/吊销表；跨进程持久化与分发由宿主决定。
- 跨 issuer 信任根要求为每个 `kid` 注册 verifier；未注册即 `UNTRUSTED_ISSUER`。
