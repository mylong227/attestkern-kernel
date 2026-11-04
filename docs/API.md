# API 文档 —— 对接参考（含完整用例）

> **对象**：把 OmniKernel 嵌进宿主进程、为它造工作台 UI、或对它的执行做审计复核的开发者。
> **口径**：所有签名与行为以本仓源码与测试为准（每条 API 都有对应判据）；子路径不承诺兼容
> （见 [BOUNDARY.md](BOUNDARY.md)），顶层 60 符号被 golden 快照锁定（改公开面必须 `--update-golden` + CHANGELOG）。
> 端到端可运行示例：[examples/headless.mjs](../examples/headless.mjs)（嵌入）、
> [examples/workbench.mjs](../examples/workbench.mjs)（工作台全流程）、
> [examples/audit-pack.mjs](../examples/audit-pack.mjs)（回执/审计）。

---

## 0. 包结构：一个顶层 + 七个子路径

```ts
import { ... } from '@omniharness/kernel';               // 顶层：稳定面（60 符号，golden 锁定）
import { ... } from '@omniharness/kernel/workbench';     // 工作台服务器（宿主进程，依赖 node:http）
import { ... } from '@omniharness/kernel/workbench-view'; // 纯投影（浏览器安全，零 node:）
import { ... } from '@omniharness/kernel/receipts';      // 回执链完整面（含 jcs / TrustStore / payloadHashOf）
import { ... } from '@omniharness/kernel/sandbox';       // OS 级沙箱族 + 能力探测表
import { ... } from '@omniharness/kernel/governance';    // 出处出证（ProvenanceIssuer）
import { ... } from '@omniharness/kernel/mcp';           // MCP 服务端装配（HTTP + stdio runner）
import { ... } from '@omniharness/kernel/tools';         // 6 个内置演示工具（Shell/ReadFile/…）
```

| 子路径 | 给谁用 | 一句话 |
| ------ | ------ | ------ |
| 顶层 | 所有宿主 | 内核主循环、组合根、回执核心、审批/沙箱基线件 |
| `workbench` | **宿主进程** | 工作台 HTTP 服务器 + 事件/提问双端口 Hub |
| `workbench-view` | **浏览器** | `projectSession`/`mergeEvents` 纯投影（零 `node:`，可直接打包） |
| `receipts` | 宿主 / 复核方 | 回执链完整 API（签发、锚定、规范化） |
| `sandbox` | 宿主 | OS 级隔离后端 + 本机能力探测 |
| `governance` | 宿主 / 审计 | 技能包出处出证与独立复核 |
| `mcp` | 宿主 | 2026-07-28 无状态 MCP 服务端装配（HTTP）与 stdio runner |
| `tools` | 演示/测试 | 内置工具类（真实系统注入自己的 ToolPort） |

---

## 1. 快速开始：最小 headless 接入

```ts
import {
  Agent, AutoApproval, ConfigFactory, MemoryStorage, MockModel,
  PassthroughSandbox, Runtime, SilentEventPort,
} from '@omniharness/kernel';

const config = ConfigFactory.build({
  workspaceRoot: '/path/to/project',   // 工具的工作区（沙箱白名单根）
  maxSteps: 8,                          // 单任务步数上限
  model: new MockModel(),               // 换成任意 ModelPort 实现（见 §4.2）
  storage: new MemoryStorage(),         // 事件落盘（生产用 JsonlStorage）
  events: new SilentEventPort(),        // 事件广播（工作台接 WorkbenchHub，见 §2）
  approvals: new AutoApproval(),        // 显式注入放行；不注入 = 缺省拒绝（见 §4.4）
  sandbox: new PassthroughSandbox(),    // 显式注入零隔离对照；不注入 = 探测 OS 隔离（见 §4.4）
});
const result = await new Agent(Runtime.createRuntime(config))
  .runTask('把 src/config.ts 的端口改成 8787');
// result.finalText / result.sessionId
```

`Agent.runTask` 签名：

```ts
runTask(prompt: string, images?: readonly ImageContent[], files?: readonly FileAttachment[],
        sessionId?: string): Promise<AgentResult>
```

- 传 `sessionId` 即**续跑既有会话**（自动加载历史事件）；
- `result.sessionId` 用于后续 `storage.load(sessionId)` 与工作台端点。

---

## 2. 工作台桥（`@omniharness/kernel/workbench`）

### 2.1 三行接线（宿主进程）

```ts
import { WorkbenchServer } from '@omniharness/kernel/workbench';

const wb = WorkbenchServer.create({
  storage,                                    // StoragePort（历史回放事实源）
  http: { host: '127.0.0.1', port: 0,         // port 0 = 内核分配；token 缺省回落 OMNI_SERVE_TOKEN
          token: 'dev-token' },               // 非回环绑定必须配令牌（fail-closed）
  corsOrigin: 'loopback',                     // 默认值；可收紧为精确 origin（'*' 自担风险）
  discoverSessions: async () => scanDisk(),   // 可选：历史会话侧边栏数据源
});
const config = ConfigFactory.build({
  /* …同 §1… */
  events: wb.hub,          // ← 事件直播（WorkbenchHub 实现 EventPort）
  userResponder: wb.hub,   // ← 提问桥（WorkbenchHub 实现 UserResponder）
});
await wb.listen();         // → { host, port, url }
```

### 2.2 HTTP API 参考

鉴权（`/api/*` 全部要求；`/health` 免）：`Authorization: Bearer <token>`（fetch/WS）·
`?token=<token>`（**EventSource 用这个**——它无法设头）· cookie `omni_serve_token`。
CORS：默认回环 origin 回显（跨端口 UI 开箱即用）；`OPTIONS` 预检免鉴权。请求体上限 1 MiB。

| 方法 + 路径 | 作用 | 成功 | 错误 |
| ----------- | ---- | ---- | ---- |
| `GET /health` | 存活探针（免鉴权） | 200 `{ok,service}` | — |
| `GET /api/sessions` | 会话列表（hub 活跃 ∪ discoverSessions 去重） | 200 `{sessions:[{sessionId,source:'live'\|'discovered',eventCount?,lastSeq?,startedAt?}]}` | 401 |
| `GET /api/sessions/:id/events` | **SSE 直播**（历史回放 → 实时；`Last-Event-ID` 头 / `?from=<seq>` 续传） | 200 `text/event-stream` | 401 |
| `GET /api/sessions/:id/state` | 一次投影快照（`WorkbenchState`） | 200 | 401 / 500 |
| `GET /api/sessions/:id` | 同 state（「点开一个会话」） | 200 | 401 |
| `POST /api/sessions/:id/answers` | 回答挂起提问 | 200 `{ok:true}` | 400 坏 body · **409 无挂起提问（防重放）** · 413 |
| `POST /api/audit/verify` | 审计包离线复核 | 200 `AuditPackVerdict` | 400 · 413 |
| 任意未知路径 | — | — | 404；路径命中但方法不对 → 405 |

#### SSE 协议细节

```
retry: 3000                 ← 流首行：浏览器重连间隔

id: 12                      ← 事件 seq（自动重连时回传为 Last-Event-ID 头）
event: tool_result          ← SessionEvent.type
data: {"id":"…","type":"tool_result",…}   ← 完整 SessionEvent JSON

: ping                      ← 15s 心跳注释帧（保活）
```

- 续传起点：自动重连带 `Last-Event-ID` 头；**首次连接**用 `?from=<seq>`（EventSource 首连无法设头）；
- 无 `seq` 的旧存档事件：仅在没有续传起点时发送；
- 数据源 = `mergeEvents(storage.load(id), hub直播缓冲)`——进程启动前的历史与直播流同序合并、按 `event.id` 去重。

#### curl 速查

```bash
curl http://127.0.0.1:PORT/health
curl -H 'Authorization: Bearer dev-token' http://127.0.0.1:PORT/api/sessions
curl -N -H 'Authorization: Bearer dev-token' 'http://127.0.0.1:PORT/api/sessions/SESS/events?from=0'
curl -X POST -H 'Authorization: Bearer dev-token' -H 'content-type: application/json' \
  -d '{"answers":[{"id":"q1","selected":["A（推荐）"]}]}' \
  http://127.0.0.1:PORT/api/sessions/SESS/answers
```

### 2.3 浏览器用例 A：`useWorkbenchSession`（React Hook，完整实现）

数据面两路并用：**首载** `GET /state` 拿全量投影 → **增量** SSE 逐帧累积原始事件 →
在浏览器本地用 `projectSession`（`@omniharness/kernel/workbench-view`，纯函数、零 node:）
重投影——与服务器同一实现同一口径，前端零事件语义知识。

```tsx
import { useCallback, useEffect, useRef, useState } from 'react';
import { projectSession, type WorkbenchState } from '@omniharness/kernel/workbench-view';
import type { SessionEvent } from '@omniharness/kernel';

export function useWorkbenchSession(baseUrl: string, token: string, sessionId: string): {
  state: WorkbenchState | undefined;
  connected: boolean;
  answer: (answers: { id: string; selected: string[] }[]) => Promise<void>;
} {
  const [state, setState] = useState<WorkbenchState>();
  const [connected, setConnected] = useState(false);
  const eventsRef = useRef<SessionEvent[]>([]);

  useEffect(() => {
    let es: EventSource | undefined;
    let cancelled = false;

    (async () => {
      // ① 首载：一次全量快照（含挂起提问）
      const init = await fetch(
        `${baseUrl}/api/sessions/${sessionId}/state?token=${encodeURIComponent(token)}`,
      );
      const initState = (await init.json()) as WorkbenchState & { messages: never[] };
      // WorkbenchState 不回传原始事件 → 事件缓冲从空开始，SSE 只补「之后」的：
      // 用 /state 的 lastSeq 作为 ?from 续传起点。
      eventsRef.current = [];
      setState(initState);

      // ② 增量：EventSource（?token= 鉴权；?from= 首连续传）
      const from = initState.lastSeq !== undefined ? `&from=${String(initState.lastSeq)}` : '';
      es = new EventSource(
        `${baseUrl}/api/sessions/${sessionId}/events?token=${encodeURIComponent(token)}${from}`,
      );
      es.onopen = () => setConnected(true);
      es.onerror = () => setConnected(false); // 浏览器自动重连（自动带 Last-Event-ID）
      for (const type of ['user','assistant','reasoning','tool_call','tool_result','system',
                          'todo','plan','question','turn_diff','model','rollback']) {
        es.addEventListener(type, (ev) => {
          const event = JSON.parse((ev as MessageEvent).data) as SessionEvent;
          eventsRef.current = [...eventsRef.current, event];
          setState(projectSession(eventsRef.current));   // 本地重投影（与服务器同口径）
        });
      }
    })().catch(() => setConnected(false));

    return () => {
      cancelled = true;
      es?.close();
      void cancelled;
    };
  }, [baseUrl, token, sessionId]);

  const answer = useCallback(
    async (answers: { id: string; selected: string[] }[]) => {
      await fetch(`${baseUrl}/api/sessions/${sessionId}/answers`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ answers }),
      });
      // pendingAsk 清空由下一次 SSE/state 反映；无需本地改
    },
    [baseUrl, token, sessionId],
  );

  return { state, connected, answer };
}
```

渲染层直接吃 `WorkbenchState`（见 §2.5 类型表）——`messages` 按 `kind` 分支：
`message`（role 上色 + `reasoning` 折叠）、`tool`（`pending:true` → 转圈；`ok:false` → 红条 + `text`；
`files` → 附件 chip）、`notice`（回滚/提问提示）。

### 2.4 浏览器用例 B：提问弹窗 / 侧边栏 / 审计页

**提问弹窗**——`state.pendingAsk` 非空即渲染：

```tsx
{state.pendingAsk && (
  <dialog open>
    {state.pendingAsk.questions.map((q) => (
      <fieldset key={q.id}>
        <legend>{q.header ?? q.question}</legend>
        {q.options?.map((o) => (
          <button key={o.label} onClick={() => answer([{ id: q.id, selected: [o.label] }])}>
            {o.label}
          </button>
        ))}
      </fieldset>
    ))}
  </dialog>
)}
```

语义：`POST /answers` resolve 内核里模型 `ask_user` 的 `await`（桥是同步语义：模型**停在原地等**，
不是轮询）；回答错位/重复 → 409；同一会话新提问会把旧 pending 以空回答放行（不静默吞）。

**侧边栏**——`GET /api/sessions`：

```ts
const { sessions } = await (await fetch(`${base}/api/sessions`, { headers: auth })).json();
// sessions: [{sessionId, source:'live'|'discovered', eventCount?, lastSeq?, startedAt?}]
// source:'discovered' 的条目来自宿主传入的 discoverSessions 钩子（进程启动前的历史）。
```

**审计页**——`POST /api/audit/verify`（M5 复核语义）：

```ts
const verdict = await (await fetch(`${base}/api/audit/verify`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body: JSON.stringify({ pack, trustStore }),   // trustStore: { "<kid>": "<SPKI PEM>" }，可选
})).json();
// verdict.ok         链结构完整（seq 连续 / 前驱哈希 / 规范形态 / 验签）
// verdict.compliant  合规档 = ok 且全部锚定且签名全部被检查且有效
// verdict.problems   [{code:'CHAIN_BREAK'|'SEQ_GAP'|'NOT_CANONICAL'|'SIGNATURE_INVALID'
//                     |'UNPROVEN_ORIGIN'|'NOT_ANCHORED'|'ANCHOR_MISMATCH', seq, detail}]
// verdict.verdicts   逐条：{seq, receiptId, chainOk, signatureChecked, signatureValid, anchored, unproven[]}
```

诚实语义（UI 文案据此）：`signatureChecked:false` = **没查**（无信任根），不是「未签名」；
`anchored:false` = 不满足合规档，是**真包但不合规**。

### 2.5 类型参考（`WorkbenchState` 全字段）

```ts
interface WorkbenchState {
  sessionId: string;
  startedAt?: string;                  // 首事件时间戳
  lastSeq?: number;                    // 高水位（续传起点）
  messages: WorkbenchMessage[];        // 按事件序
  todos: { content: string; status: string }[];   // 最新 todo 快照
  plan: unknown;                       // 最新 plan 事件 payload
  usage: unknown[];                    // model 事件原始 payload（聚合口径由 UI 定）
  turnDiffs: string[];                 // 本仓回合级 unified diff
  pendingAsk?: PendingAsk;             // {sessionId, questions: AskQuestion[], askedAt}
}
interface WorkbenchMessage {
  seq?: number; kind: 'message' | 'tool' | 'notice';
  role?: 'user' | 'assistant' | 'system';          // kind=message
  toolName?: string; callId?: string;              // kind=tool
  ok?: boolean; pending?: boolean;                 // kind=tool：pending=运行中
  files?: readonly string[];                       // 附件文件名
  text?: string;                                   // kind=notice / 工具 error
  content: string;
  reasoning?: string;                              // assistant 的思考文本
  timestamp: string;
}
```

### 2.6 Node 端用例：程序化消费（非浏览器）

```ts
import { WorkbenchHub } from '@omniharness/kernel/workbench';

const hub = new WorkbenchHub();
const unsubscribe = hub.subscribe(sessionId, (event) => {
  if (event.type === 'tool_result') console.log('工具结果到达', event.seq);
});
// hub 既是 EventPort 也是 UserResponder：
const answers = await hub.ask([{ id: 'q1', question: '继续？' }], { sessionId });
hub.answer(sessionId, [{ id: 'q1', selected: ['是'] }]);   // 程序代答（测试/自动化）
unsubscribe();
```

---

## 3. 事件类型参考（`SessionEvent`）

会话事件是**模型所见事实源**（append-only JSONL，`seq` 单调）；工作台 SSE 的每一帧就是一条完整事件。

| `type` | payload 形状 | UI 呈现建议 |
| ------ | ------------ | ----------- |
| `user` | `{content}` | 用户消息气泡 |
| `assistant` | `{content, toolCalls?}` | 助手气泡（`toolCalls` 可渲染工具意图 chips） |
| `reasoning` | `{content}` | 折叠「思考过程」（投影时挂到紧随的 assistant） |
| `tool_call` | `{callId, name, args, thoughtSignature?}` | 副本自留（`args` 可能含敏感值，展示自行取舍） |
| `tool_result` | `{callId, ok, output?, error?, files?}` | 工具卡片（成功/失败/附件；`files[].name`） |
| `system` | `{content}` | 系统提示条（`OMNI_COMPACTION_V1` 前缀 = 内部记账，`projectSession` 已剔除） |
| `question` | `{questions}` | 「模型在提问」痕迹（live 状态看 `pendingAsk`） |
| `todo` | `{todos:[{content,status}]}` | 待办清单整幅刷新 |
| `plan` | 计划对象 | 计划面板整幅刷新 |
| `turn_diff` | `{diff}` | 「本回合改了什么」diff 视图 |
| `model` | `{usage, modelName?}` | token/成本计量 |
| `rollback` | `{callId, ok, note}` | 回滚墓碑提示（M6：回滚不再抹掉自己的痕迹） |
| `session_meta` | `{workspace}` | 会话元信息（不进模型上下文） |

---

## 4. 内核嵌入 API

### 4.1 `ConfigFactory.build` 常用字段

| 字段 | 类型 | 缺省语义（fail-closed 口径） |
| ---- | ---- | -------------------------- |
| `workspaceRoot` | `string` | 必填；工具工作区/沙箱白名单根 |
| `model` | `ModelPort` | 必填（或 `modelRouter`）；见 §4.2 |
| `storage` | `StoragePort` | 事件持久化（`MemoryStorage` / `JsonlStorage`） |
| `events` | `EventPort` | 事件广播（`SilentEventPort` / `ConsoleEventPort` / `WorkbenchHub` / OTLP 包装） |
| `approvals` | `ApprovalPort` | **不注入 = `DenyApproval` 全拒绝**（0.1.0-alpha.5 起的 BLOCKER 修复）；放行须显式 `AutoApproval` |
| `sandbox` | `SandboxPort` | **不注入 = 探测 OS 级隔离**（Landlock / Windows 原生写隔离）；探测不到落 `PolicySandbox`（黑名单）+ 显式告警；`OMNI_SANDBOX_STRICT=1` 时探测失败即拒绝启动 |
| `tools` | `ToolPort` | 不注入 = 内置注册表（shell/read/write/edit/glob/grep/grep/web/子代理/ask_user/checkpoint/rollback…）；**注入即整体替换**（默认注册表不再可用） |
| `userResponder` | `UserResponder` | `ask_user` 的回答端（TTY 用 Console，否则 Default；工作台注入 `wb.hub`） |
| `maxSteps` | `number` | 单任务步数上限（0 = 不限，慎重） |
| `compactionMaxTokens` / `compactionKeepRecent` | `number` | 压缩阈值 / 保留最近消息数（压缩是**确定性重建**，零模型调用） |
| `plan` / `planMode` | `PlanPort` / `boolean` | 计划态只读门禁 |
| `todo` | `TodoPort` | 待办状态源 |

### 4.2 自定义 `ModelPort`（接任意厂商）

```ts
import type { ModelPort, ModelRequest, ModelOutput } from '@omniharness/kernel';

const myModel: ModelPort = {
  name: 'my-model',
  async generate(request: ModelRequest): Promise<ModelOutput> {
    // request.messages: ModelMessage[]（role/content/toolCalls/toolCallId）
    // request.tools: ModelToolSpec[]（工具 schema；模型要调工具就返回 toolCalls）
    // 返回 {text} 或 {toolCalls:[{id,name,arguments}]}——主循环自动续跑
    const reply = await myHttpCall(request);
    return reply;
  },
};
```

要点：`assistant` 消息的 `toolCalls` 与 `tool` 消息的 `toolCallId` 必须按 OpenAI 多轮格式配对
（内核保证投影合法，见 §3）；采样/上限经 `request.temperature` / `maxOutputTokens` / `role` 透传。

### 4.3 自定义 `ToolPort`

```ts
import type { ToolPort, ToolCall, ToolResult } from '@omniharness/kernel';

const myTools: ToolPort = {
  name: 'my-tools',
  list: () => [{ name: 'deploy', description: '…',
                 parameters: { type: 'object', properties: { env: { type: 'string' } }, required: ['env'] } }],
  execute: async (call: ToolCall): Promise<ToolResult> => {
    try { return { callId: call.id, ok: true, output: JSON.stringify(await deploy(call.arguments)) }; }
    catch (e) { return { callId: call.id, ok: false, error: String(e) }; }  // 失败也要回结果（配对不变量）
  },
};
// ConfigFactory.build({ tools: myTools, ... })
```

门禁自动生效：审批（`gate`）→ 沙箱 → pre/post 钩子 → 执行 → 结果记录（按模型调用序落盘）。

### 4.4 缺省语义速查（fail-closed 的真实含义）

| 项 | 不注入时 |
| -- | -------- |
| 审批 | `DenyApproval`——一切变更类工具被拒（负例：`agentGateContract` m6-approval-default-deny） |
| 沙箱 | 探测 OS 隔离 → 无则 `PolicySandbox`（黑名单，**非隔离**）+ warn；`OMNI_SANDBOX_STRICT=1` 拒绝启动 |
| 提权沙箱 | `PolicySandbox`（提权后仍拦危险命令） |
| 升级 | `DenyEscalation` |
| 用户回答 | TTY → Console；非 TTY → Default（占位回答） |

---

## 5. 回执与审计 API（`@omniharness/kernel/receipts` + 顶层）

### 5.1 签发回执链

```ts
import { ReceiptChain, JoseReceiptSigner, Rfc3161Anchor } from '@omniharness/kernel/receipts';

const signer = await JoseReceiptSigner.create({ kid: 'k1' });      // 或注入 privateKey
const trustStore = { k1: signer.publicSpki() };                     // 交给复核方（kid → SPKI PEM）

const chain = new ReceiptChain({
  issuerId: 'my-issuer',                                            // 单 issuer 单链
  signer,                                                           // 不注入 ⇒ signature:null（如实）
  anchor: new Rfc3161Anchor({ tsaUrl: 'https://your-tsa/stamp' }),  // 不注入/无网 ⇒ anchors:[]（如实）
});
await chain.append({ sessionId, action:
  { kind: 'tool_call', toolName: 'write_file', argsDigest: sha256(argsJson), ok: true } });
// payloadHash = SHA256(utf8(JCS(payload)))；previousReceiptHash 链式；创世 = 64 个 '0'
const pack = { issuerId: 'my-issuer', exportedAt: new Date().toISOString(), receipts: chain.export() };
```

`ReceiptAction` 三形态：`tool_call{toolName,argsDigest,ok}` / `model_call{model,promptDigest,ok}` /
`checkpoint{label,eventCount}`——**摘要入链、正文不入**（参数可能含敏感值）。

### 5.2 离线复核（第三方，零出网）

```ts
import { verifyAuditPack } from '@omniharness/kernel/receipts';
const verdict = verifyAuditPack(pack, trustStore);
// 或完全不信任本仓代码：node scripts/verifyReceipts.mjs pack.json trust.json
// （独立实现的 JCS/SHA-256——「第三方能否复核」的可行性证明）
```

检出保证（变异判据自证）：改 payload → `CHAIN_BREAK`；删首条 → `SEQ_GAP+CHAIN_BREAK`；
换锚 → `ANCHOR_MISMATCH`（令牌必须内嵌本回执哈希）；重排 → `SEQ_GAP`；
无信任根 → `UNPROVEN_ORIGIN` 且 `signatureChecked:false`（**没查不说成查过**）。
字段映射与未实现项：[RECEIPTS.md](RECEIPTS.md)。

### 5.3 出处出证（`@omniharness/kernel/governance`）

```ts
import { ProvenanceIssuer } from '@omniharness/kernel/governance';
const cert = new ProvenanceIssuer(ledger).build({ packName, issuedAt, assets });
const check = ProvenanceIssuer.verify(cert, { trustedPublicKeys });  // 收证方独立复核，不访问签发方
// check.signatureChecked === false（无信任根时）——诚实纪律与回执链同源
```

---

## 6. 其他子路径速览

| 子路径 | 关键 API | 用例位置 |
| ------ | -------- | -------- |
| `sandbox` | `SandboxCapabilityTable.describe(root)`（本机探测表）；`LinuxLandlockSandbox` / `WindowsNativeSandbox` / `ContainerSandbox` / `RestrictedSandbox`… | `tests/unit/isolationLadder.test.ts`、能力表逐条 `real/basis/actionable` |
| `governance` | `ProvenanceIssuer` | `examples/audit-pack.mjs` |
| `mcp` | `McpHttpAssembly.create(runtime, {workspaceRoot, http})`——外部 MCP 调用与本地同过审批/沙箱门禁 | `tests/contract/mcpServeWiring.test.ts` |
| `tools` | `ShellTool` / `ReadFileTool` / `WriteFileTool` / `EditFileTool` / `GlobTool` / `GrepTool` | `tests/unit/workspaceFileCoordinator.test.ts` |

---

## 7. 错误与状态码总表（工作台服务器）

| 状态 | 场景 |
| ---- | ---- |
| 200 | 成功 |
| 204 | 预检通过 |
| 400 | body 非法 JSON / 形状不对 |
| 401 | `/api/*` 缺/错令牌（Bearer / `?token=` / cookie 三选一） |
| 404 | 未知路径 |
| 405 | 路径命中但方法不对 |
| 409 | 回答了一个不存在的挂起提问（防重放） |
| 413 | body > 1 MiB |
| 500 | 未预期错误（detail 为 message；500 级会写 warn 日志） |

启动期错误（fail-closed，直接抛）：非回环绑定无令牌（`ServerAuthGuard.assertBindSafe`）；
strict 沙箱探测失败；`ReceiptChain` 空 issuerId。

---

## 8. 版本与兼容性

- **顶层 60 符号**由 `scripts/api-golden.json` 锁定：任何增删/改名都会让 `npm run verify` 变红，
  必须显式 `--update-golden` 并记 CHANGELOG；
- **子路径不承诺兼容**（`workbench`/`receipts`/`sandbox`/`governance`/`mcp`/`tools`/`workbench-view`
  及 `dist/*` 直取）；依赖内部路径的调用方请在 M2 迁移桥口径下自担；
- 行为级破坏性变更（如缺省审批/沙箱语义）在 [CHANGELOG.md](../CHANGELOG.md) 的 BREAKING 小节逐条列出；
- 成熟度元数据机检：`maturity:check`（L1+ 必带证据；无法验证的主张降级 `L0-unverified` 并注明恢复路径）。
