# CTA 上下文污点隔离（Context Taint Isolation）

> **状态**：`@beta`；实现 IETF WIMSE `draft-durga-wimse-ctx-isolation-00` 的**可执行子集**。
> 草案是个人稿、未获 IETF 背书；本实现只覆盖「污点级 + 数据面 Merkle + 效果类 + step-up
> 执行前拦截」，不覆盖 COSE_Sign1 线格式、HTTP 头全链、MCP `_meta` 全链互操作（后续）。
> **判据**：`tests/unit/contextTaint.test.ts` + `tests/contract/auditWiring.test.ts`（enforce 路径）。

## 1. 问题

提示注入的经典路径是「读到外部内容 → 模型把内容当指令 → 调用写/执行工具」。
本仓原有 `ProvenanceTracker` 是**字符串片段匹配**（可被改写/编码绕过，默认关闭），
只能算下限。CTA 把「这段控制面调用由什么污点级的数据面上下文诱发」变成**可记录、可签名、
可执行前拦截**的判定。

## 2. 三档

| 模式 | 行为 | 默认 |
| --- | --- | --- |
| `off` | 不跑、零开销 | `Agent` 直构 |
| `shadow` | 跑、写 `context_taint` 审计记录、只记不拦 | `OmniKernel.create()` |
| `enforce` | 污点非 `TRUSTED_ONLY` 且效果类非 `READ_ONLY` ⇒ 必须有匹配 step-up 回执，否则拒 | 宿主显式开 |

`capabilities().securityPosture.ctaMode` 如实报告当前档位。

## 3. 污点与效果类

- 污点级（单调不降）：`TRUSTED_ONLY` → `MIXED_TAINT`（文件/本机输出）→
  `UNTRUSTED_INGESTED`（外部/记忆/未知）→ `QUARANTINED`（保留）。
- 效果类：`READ_ONLY` / `STATE_MUTATING` / `PRIVILEGED_ACTUATE`（由 `ToolIntentPolicy` 映射；
  exec/network/delete/high-risk → privileged）。
- `needsStepUp = effectClass != READ_ONLY && taintLevel != TRUSTED_ONLY`。

数据面 Merkle 根：对当前 context epoch 的有序 JCS 数据块做域分离叶子
（`SHA256(0x00 || JCS(chunk))`），内部节点复用 `EventMerkle.rootOf`（RFC 6962 奇数上提）。
系统提示摘要：`SHA256(JCS(systemParts))`。

## 4. 接线

```ts
const kernel = await OmniKernel.create({
  workspaceRoot: process.cwd(),
  model,
  config: {
    ctaMode: 'enforce',
    // 宿主必须提供 step-up 回执端口；缺省无回执 ⇒ 染污的写/执行一律拒（fail-closed）。
    ctaStepUp: {
      authorize: async (request) => approvalUi.requestReceipt(request),
    },
  },
});
```

`StepToolExecutor` 在门禁通过后、执行前：

1. 从事件流派生 `ContextTaint`（每批一次）；
2. 计算效果类与 `needsStepUp`；
3. `enforce` 档请求 `ctaStepUp.authorize({decisionId, toolName, requestDigest, taintLevel, effectClass})`；
4. 写 `context_taint` 审计记录（含数据面 Merkle 根、系统提示摘要、可选 step-up 回执哈希）；
5. 回执缺失/请求摘要不匹配/过期/scope 不覆盖 ⇒ 返回 `policy-denial`，补配对
   `tool_call` + `tool_result`（模型看得到拒绝原因）。

`StepUpReceipt` 必须绑定 `requestDigest`（不是「本会话已批准」），`expiresAt` 必须晚于当前时间；
`scope` 为空表示仅对该请求有效，`tool*` 可做前缀通配。

## 5. MCP 互操作（服务端）

外部 MCP 客户端可在 `tools/call` 的 `_meta` 里携带 CTA 信封：

```json
{
  "name": "write_file",
  "arguments": { "path": "a.ts" },
  "_meta": {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/ctxIsolation": { "ctaVersion": "1.0", "...": "..." }
  }
}
```

- 注入 `McpServerOptions.cta`（`McpCtaPort`）后，`tools/call` 会调用
  `verify({attestation, toolName, arguments})`；`ok:false` 即 `-32602`，不执行工具。
- `OmniKernel.create({ config: { mcpCta: port } })` 自动注入到 `mcpServe`；
  `McpHttpAssemblyOptions.cta` / `McpServeOptions.cta` 也可手动注入。
- 未注入端口 ⇒ 不检查 `_meta.ctxIsolation`（零行为变更，能力诚实）。
- **诚实边界**：服务端接收/校验与**客户端主动发送**都已接线（见下）。

### 5.1 客户端方向（内核作为 MCP 客户端）

- `StepToolExecutor` 在 CTA 非 `off` 时为每个调用构建信封，放入
  `ToolContext.ctxIsolation`；
- `McpGateway` 把该上下文透传给 `McpClientPort.callTool(name, args, ctxIsolation)`；
- `McpStatelessClient` / `McpClient` / `SdkMcpClientAdapter` 将其写入
  `_meta['io.modelcontextprotocol/ctxIsolation']`；
- HTTP 传输也可发 `mcp-ctx-isolation` 头（JSON 或 base64url JSON）；服务端
  `McpHttpServer` 在请求体没有 `_meta.ctxIsolation` 时把头值合并进去（body 优先），
  坏头直接 `400` 不执行工具；
- 判据：`tests/unit/mcpStatelessClient.test.ts` 的 `_meta.ctxIsolation` 用例 +
  `tests/contract/mcpMrtrWiring.test.ts` 的 `mcp-ctx-isolation` 头用例。

## 6. 诚实边界

**证明**：这次控制面调用发生在一个被标记为某污点级的上下文 epoch 中；数据面 Merkle 根与
系统提示摘要可复核；enforce 档拒绝有可读原因并可进审计链。

**不证明**：

- 污点级是「模型一定被注入」——它只是来源分类；
- 数据本身可信（外部内容仍可能是假的）；
- step-up 回执的签名/审批者身份由宿主 `StepUpPort` 负责；本仓只校验绑定/时间/scope；
- 服务端接受 `mcp-ctx-isolation` HTTP 头；内核 SDK HTTP 传输通过 `CtaRequestContext`
  逐调用自动附加该头（并发隔离），同时仍在 `_meta.ctxIsolation` 携带信封。

因此默认 `shadow` 先攒误报，再按动作类升 `enforce`；不要把它当成「零误报的注入防火墙」。
