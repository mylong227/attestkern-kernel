# 2026-12 预研 A：新提升需求设计（外部前沿对照 + 缺口核实版）

> 依据用户指令「调研现在最新的最优最好用的功能（GitHub），给出相关的需求设计与需求设计草图」。
> 本文先核实代码面缺口，再对照四路外部调研（协议/harness、运行时框架、记忆与上下文、
> 安全/观测/评测，2026-12 口径 40+ 一手来源）裁决需求。每条需求带机检验收判据
> （AGENTS.md 纪律 10：禁止用叙事代替机检）。基线 alpha.60 @ 2048bcd9。

---

## 0. 一页结论

| # | 方向 | 判词 | 置信 |
| --- | --- | --- | --- |
| 1 | **interrupt/resume 是运行时最大缺口** | 审批在 ToolGate 内同步等待（`approvalTimeout.ts` 到点拒绝），`TurnOutcome` 只有 `truncated/aborted`，无「挂起→持久化→任意时刻恢复注入」形态；LangGraph/PydanticAI/OpenAI/MSAF 四家已收敛为标准 | 高（代码核实 + 四源一致） |
| 2 | **网络出口白名单代理是安全最后一环** | `networkEgressOptions.ts` 仅 `blockAll/lookup`；文件沙箱与网络隔离未成对。Claude sandbox-runtime（开源）实证「文件+网络双边界」降 84% 弹窗 | 高 |
| 3 | **MCP V2 是半成品** | `PROTOCOL_VERSION_V2 = '2026-07-28'` 常量与 `tasks/get|update|cancel` 方法名已在，但无状态化 `_meta` 协商 / `server/discover` / `subscriptions/listen` / MRTR 未接线 | 高 |
| 4 | **memory tool 兼容 + 后台固化是记忆侧最优投入** | 全行业收敛为文件式记忆（Anthropic memory tool / CLAUDE.md）；本仓有 remember/recall/scratchpad 但无 `/memories` 六命令兼容面，无后台固化 | 高 |
| 5 | **不引入外部 durable 引擎** | 事件日志回放 + checkpoint 已覆盖 Temporal/DBOS 的 80% 场景；业界共识是「引擎适配层化」而非绑定 | 高 |
| 6 | **评测缺可靠性曲线** | 40 fixture pass@1=1.0 无区分度（PLAN-M R5 已立案）；补 METR 式 50%/80% 时间窗双阈值 | 高 |

**Top 5 主线（本轮裁决）**：R1 interrupt/resume → R2 出口白名单代理 → R3 memory tool + 后台固化 → R4 MCP V2 收口 → R5 可靠性评测曲线。次线：A2A v1.0 / Skills MCP 源 / OTel GenAI v0.1 对齐 / contextual indexing / 双时态字段。

---

## 1. 缺口核实（代码面取证，2026-12-07）

| # | 断言 | 证据 |
| --- | --- | --- |
| 1 | 审批同步等待，无挂起形态 | `src/kernel/core/approvalTimeout.ts`（到点拒绝）；`TurnOutcome`（`turnRunner/turnOutcome.ts`）仅 `steps/finalText/usageTokens/truncated/aborted/verificationState` |
| 2 | egress 无域名白名单 | `src/contracts/ports/runtime/sandbox/networkEgressOptions.ts`：仅 `blockAll` 语义 + `lookup`；`adapters/sandbox/networkEgressGuard.ts` 无本地代理 |
| 3 | MCP V2 半成品 | `protocols/mcp/mcpProtocol.ts:115-117` 两版本常量并存；`METHOD_TASKS_GET/UPDATE/CANCEL` 已声明；`mcpClient.ts:82` 仍发旧版 `PROTOCOL_VERSION`；资源读取已兼容 V2 形状（mcpClient.ts:130） |
| 4 | 记忆工具无 Anthropic 兼容面 | `adapters/tool/memory/`：rememberTool/recallTool/memorySearchTool/scratchpadTool/longTermMemoryTools——无 `/memories` 目录式六命令 |
| 5 | 无后台记忆固化 | `adapters/memory/` 有 memoryExtractor/spacingEffect/timeDecay，均同步路径；无空闲时后台 agent |
| 6 | 事实卡无双时态 | `temporalFactCard.ts:30-31` 仅 `expiresAt`；无 `validAt`/`recordedAt` |
| 7 | 压缩未事件化 | `contextCompactor.ts` + `deterministicCompressor.ts` 确定性有测试背书，但压缩决策不落 `AppendOnlyEventLog` 事件 |
| 8 | fork 是会话复制，非扇出 | OPERATIONS §3：`fork` 复制历史到新 id；`subagentOrchestrator.ts` 有编排，但无「探索分支只回传摘要」的前缀复用形态 |

---

## 2. 外部调研汇总（四路，2026-12 口径）

### 2.1 协议层

| 协议 | 版本 | 关键新增 | 来源 |
| --- | --- | --- | --- |
| MCP | 2026-07-28（TS SDK 2.0） | 移除协议级 session（无状态化，能力进每请求 `_meta`）、`server/discover`、`subscriptions/listen` 单长连、Tasks 转正式扩展（SEP-2663）、MRTR 多轮请求（`input_required`+原请求重试）、官方扩展体系（SEP-3392：apps/tasks/events/skills） | modelcontextprotocol.io |
| ACP | v1.35 / v2.0-beta | 会话模式切换、权限请求 fail-closed、markdown 渲染、MCP 消息归因 | agentclientprotocol.com |
| A2A | **v1.0**（入 AAIF） | 方法重命名、AgentCard **JWS 签名**、多租户 `tenant` 路由、`A2A-Version` 协商、`google.rpc.Status` 统一 | a2a-protocol.org |
| AG-UI | 稳定推进 | `outcome: interrupt` 中断恢复正式化、SUBAGENT 事件（嵌套 attribution）、Activity/Reasoning 事件、STATE_DELTA（RFC6902） | docs.ag-ui.com |
| Agent Skills | SEP-2640 Final（MCP 官方扩展） | SKILL.md 标准 + MCP Resources 暴露技能；Claude Code/Gemini CLI/Codex 均采用 | agentskills.io |

### 2.2 运行时框架

| 共识 | 形态 | 来源 |
| --- | --- | --- |
| interrupt 是一等事件 | run 以结构化请求对象结束 → 持久化 → 恢复注入结构化结果（approve/deny/override_args） | LangGraph `interrupt()`、PydanticAI `DeferredToolRequests`、OpenAI `RunToolApprovalItem`、MSAF `request_info()` |
| per-step 持久化 | 每 settled step 快照（PydanticAI StepPersistence、CrewAI `@persist`、MSAF superstep 边界） | 各家文档 |
| fork/time-travel 标准化 | LangGraph state history、CrewAI `restore_from_state_id` | 各家文档 |
| durable 引擎适配层化 | PydanticAI 一个 agent 附 10 引擎；运行时与持久化引擎解耦 | pydantic.dev |
| 预算四类化 | request/output tokens、tool_calls、**cost**，超限标 `interrupted` 可续 | PydanticAI usage limits |

### 2.3 记忆与上下文

| 共识 | 形态 | 来源 |
| --- | --- | --- |
| 文件系统即记忆 | Anthropic memory tool（`/memories` 六命令，纯客户端实现）+ CLAUDE.md/NOTES.md；官方数据叠加 +39%、百轮搜索省 84% token | claude.com/blog/context-management |
| 后台固化 | Letta sleep-time agents / mem0 Dream：空闲时后台 agent 重写记忆块，不占交互延迟 | letta.com、mem0.ai |
| KV-cache 第一杠杆 | append-only、稳定前缀、稳定工具序 | Anthropic/Manus 工程文 |
| compaction 是最后防线 | sub-agent 隔离探索、主干只回传 1-2k 摘要 | Effective Context Engineering |
| 双时态事实 | 每条事实记 `valid_at`+`recorded_at`，过期失效不删除 | Zep Graphiti |
| contextual retrieval | chunk 加上下文前缀再入索引，失败率 -49% | anthropic.com/news/contextual-retrieval |
| 前缀 fork（Manus Branch） | 任意消息分叉并行会话继承全史，主干收摘要 | manus.im/blog/manus-branch |

### 2.4 安全 / 观测 / 评测

| 项 | 状态 | 来源 |
| --- | --- | --- |
| Claude sandboxing 开源 | seatbelt/bwrap+seccomp+netns+本地代理按域名 allowlist 中转；**Windows 原生不沙箱**（本仓 Rust 受限令牌是差异化）；降 84% 弹窗 | code.claude.com/docs/en/sandboxing |
| OWASP Agentic Top 10 | 2026-09 发布（ASI01-10：目标劫持/工具滥用/记忆投毒/级联失效…） | genai.owasp.org |
| OTel GenAI semconv | 独立仓 v0.1.0（2026-11-21，Development）：execute-tool span、`gen_ai.conversation.id`、MCP/A2A 专用约定 | github.com/open-telemetry/semantic-conventions-genai |
| 权限流水 | Claude SDK 六步确定性流水（hooks→deny→ask→模式→allow→回调）；`auto` 分类器已有公开绕过 → 确定性规则优先 | code.claude.com/docs/en/agent-sdk/permissions |
| 评测格局 | Terminal-Bench 4.1 + harbor 执行标准；SWE-bench PRO（防污染）；Gaia2 异步动态环境；**METR 时间窗 50%/80% 双阈值**直接可移植 | tbench.ai、metr.org |
| 长任务 harness 方法论 | initializer/coding agent 双角色 + JSON feature list 逐项验证——确定性 fixture 思想官方背书 | anthropic.com/engineering/effective-harnesses-for-long-running-agents |

---

## 3. 需求总表（主线 5 + 次线 5，每条带机检判据）

> 「对冲」列 = 预算增长项的同轮抵扣来源（drift 只降不升）。

### 主线

| # | 需求 | 一句话 | 机检判据 | 规模 | 对冲 |
| --- | --- | --- | --- | --- | --- |
| **R1** | **一等 interrupt/resume** | 回合以结构化挂起态结束（审批/提问/外部输入），宿主可持久化、跨进程、任意时刻恢复注入结果 | ① `TurnOutcome` 增 `interrupted` + `pendingRequests[]`（含 requestId/kind/payload 摘要）② 新事件 `turn_interrupted`/`turn_resumed` 入 append-only 契约测试 ③ resume 注入 `override_args`/`denied` 两路径用例 ④ 挂起态可经 StoragePort 往返（重启模拟） | core ~+150，contracts ~+60 | `errors.unknownSites` 棘轮消化新增分类；`src.lines` 用 offpath 退役对冲 |
| **R2** | **出口域名白名单代理** | 文件沙箱 + 网络隔离成对：本地 MITM 代理按域名 allowlist 中转，凭证不出代理 | ① `NetworkEgressOptions` 增 `allowedDomains` + `proxyMode` ② canary：allowlist 外域名必拒（真实进程）③ 凭证只注入代理层（env 白名单断言扩展）④ 能力表三档：代理可用/仅阻断/无隔离 | adapters ~+220，rust ~+80 | dangerous-commands.json 不动；`native` 面走 rust/ 差分 |
| **R3** | **memory tool 兼容 + 后台固化** | `/memories` 目录六命令（view/create/str_replace/insert/delete/rename）工具 + 回合间空闲时后台固化事件日志→记忆卡 | ① 六命令契约测试（与 Anthropic 形状逐字段对齐）② 固化经 `EffectExecutor`（非工具副作用单出口）+ 可取消 ③ 固化产物落长期记忆卡并进审计（事件可溯） | adapters ~+260 | memoryExtractor 现有蒸馏收敛为同一折叠（第二份手写即收敛信号） |
| **R4** | **MCP 2026-07-28 收口** | 客户端/服务端 V2 能力协商补齐：无状态 `_meta`、`server/discover`、`subscriptions/listen`、MRTR、Tasks 正式扩展 URI | ① `McpProtocol` 版本矩阵测试（V1/V2 双形状）② V2 握手不发 `Mcp-Session-Id` 断言 ③ MRTR `input_required`→R1 resume 桥接用例 ④ tasks 状态机（working/input_required/cancelled）对账 | protocols ~+180 | 旧 V1 兼容层按 deprecated 只删不增 |
| **R5** | **可靠性评测曲线** | fixture 按 PLAN-M R5 分档后，报告增 METR 式 50%/80% 时间窗双阈值 + experiment-vs-baseline 回归入库 | ① `bench/behavior-baseline.json` schema 增 `timeHorizon` 分桶 ② pass@1<1.0（新档有失败）③ A/B 配对报告落账（`abMetrics`） | eval ~+120 | scripts 增量由散文退役对冲 |

### 次线（按需拉入）

| # | 需求 | 一句话 | 机检判据 | 规模 |
| --- | --- | --- | --- | --- |
| R6 | A2A v1.0 对齐 | 方法重命名 / AgentCard JWS 验签 / tenant / 版本头 | JWS 验签正反用例；旧方法名映射测试 | ~+140 |
| R7 | Skills MCP 源（SEP-2640） | 本地目录 + MCP Resources 双源统一装载；`allowed-tools` 预授权过 ToolGate | 双源 discover 等价性测试；预授权清单进门禁审计 | ~+100 |
| R8 | OTel GenAI v0.1 对齐 | execute-tool span / `gen_ai.conversation.id` / MCP 约定映射 | span 属性矩阵测试（genAiSemconv 扩展） | ~+90 |
| R9 | contextual indexing | 入库 chunk 生成上下文前缀（RetrievalPort 内部，不动公开面） | 检索失败率 A/B（longmem 口径）；索引侧单测 | ~+110 |
| R10 | 双时态记忆字段 | 事实卡增 `validAt`/`recordedAt`；召回支持时点查询 | 时点查询属性测试（P1 生成器范式） | ~+60 |

### 明确不做（本轮裁决，含理由）

| 项 | 理由 |
| --- | --- |
| 引入 Temporal/DBOS 等外部 durable 引擎 | 事件日志回放 + checkpoint 覆盖 80% 场景；外部引擎的确定性约束成本高于收益（PydanticAI 的做法是适配层，我们也留 `StoragePort` 即可） |
| WASM 工具沙箱 | agent 工具链落地仍以边缘场景居多，未成主流；沙箱阶梯已有 OS 级实现 |
| dual-LLM pattern | 2026 未大规模工程化，Anthropic 官方工程文均未采用 |
| GraphRAG 进会话记忆 | 重索引成本高，适合静态语料；会话记忆走文件式+事实卡 |
| 云沙箱（E2B/Modal/Daytona）绑定进内核 | 与「可嵌入内核」定位冲突；宿主可自实现 `SandboxPort`，最多给 examples |
| bypass/auto 模型分类器审批 | `auto` 分类器已有公开绕过；本仓 fail-closed + 确定性规则优先，不改 |

---

## 4. 需求设计草图

### 4.1 R1 interrupt/resume（挂起-恢复协议）

```text
宿主进程 A                                    宿主进程 B（重启后）
─────────                                    ─────────
Agent.runTask ─┐                             OmniKernel.resume(sessionId, [ResumeCommand])
               │                              │
StepRunner ────┤  ToolGate: 审批 → 无响应      ├─ hydrate: 事件日志读到 turn_interrupted
               │  （挂起而非超时拒绝）          │     → 重建 pendingRequests[]（幂等）
               ▼                              ├─ StepRunner 从挂起步续跑：
TurnRunner.closeTurn({                        │     ResumeCommand.approve → 放行工具步
  outcome: 'interrupted',                     │     ResumeCommand.deny → 补失败 tool_result
  pendingRequests: [{                         │     ResumeCommand.override(args) → 带新参执行
    requestId, kind: 'approval'|'question',    │     （PydanticAI DeferredToolResults 语义）
    payloadDigest,                             └─ 继续同一 TurnRunner（预算/台账接续）
    resumeToken                                事件只追加：turn_resumed 记录命令与来源
  }]
})
事件流：… tool_call → turn_interrupted(seq=n) ──▶ … turn_resumed(seq=n+1) → tool_result → …
约束：append-only 不破坏；挂起步的 usage 已入账；resumeToken 绑会话防重放（复用回执 fencing）。
```

### 4.2 R2 出口域名白名单代理（sandbox-runtime 模式）

```text
工具进程（沙箱内）
  │  shell/fs/网络
  ▼
SandboxPort（文件边界不变：Landlock/Seatbelt/受限令牌）
  │  全部网络强制指向本地代理（netns/socat 或环境变量注入）
  ▼
EgressProxy（内核内新类，adapters/sandbox/egressProxy.ts）
  │  ├─ allowlist：defaults/egress-allowlist.json（缺省空 = 全拒，fail-closed）
  │  ├─ 域名解析→放行；DNS 复用 lookup；TLS 终止在代理（凭证仅代理持有）
  │  └─ 每条出站记事件（域名/字节数/裁决）→ 进回执链旁路
  ▼
外部网络
能力表三档：proxy(白名单+凭证隔离) / blocked(仅全拒) / none(非 strict 落 warn)
```

### 4.3 R3 memory tool + 后台固化

```text
模型侧（Anthropic 兼容形状）                 内核侧
──────────────────────────                 ────────
memory tool 六命令                          MemoryToolAdapter（adapters/tool/memory/）
  view / create / str_replace /              │  落 <ws>/.omniharness/longterm/memories/
  insert / delete / rename              ───▶ │  每命令过 ToolGate（记审计）
                                          │
回合间空闲（drain 后 / 无在跑回合）          ▼
  MemoryConsolidator（经 EffectExecutor）   事件日志 ──▶ 抽取器（复用 memoryExtractor）
  可取消 / 有界（步数+token 上限）            │  写回记忆卡（timeDecay/temporalGraph 不变）
                                            └─ 固化动作本身落事件（可审计、可回放）
```

### 4.4 R4 MCP V2 请求形态

```text
V1（现状）                                 V2（2026-07-28）
initialize 握手 + Mcp-Session-Id    →     无状态：每请求 _meta 携版本/能力
GET + SSE 恢复                      →     subscriptions/listen 单长连
server→client 直接请求（elicitation）→    MRTR：结果 resultType=input_required
                                          + 客户端重试原请求（桥 R1 resume）
tasks（实验）                       →     tasks 正式扩展 io.modelcontextprotocol/tasks
                                          tasks/get 轮询 + tasks/update 客户端输入
McpProtocol 版本矩阵：V1/V2 双形状共存测试，V1 只删不增（deprecated）。
```

### 4.5 分层落点（不破边界）

```text
entry        新增符号只进 curated 子路径（api:check 锁 60 不变）
   │
kernel       R1 core/turnRunner+loop ｜ R2 adapters/sandbox/egressProxy
   │         R3 adapters/{tool/memory, memory} ｜ R5 eval/
   │
protocols    R4 protocols/mcp ｜ R6 protocols/a2a ｜ R7 MCP skills 源
   │
contracts    R1 ResumeCommand/pendingRequest ｜ R2 NetworkEgressOptions 扩展
             （端口先行，实现后置——既有纪律）
```

---

## 5. 预算影响与对冲

| 指标 | 主线增量预估 | 对冲 |
| --- | --- | --- |
| `src.lines`（cap 177,635） | R1–R5 约 +830 | offpath 台账退役 + V1 兼容层删除 + R3 收敛重复蒸馏 |
| `src.files`（cap 2,759） | 约 +14 | 同上 |
| `pkg.subpaths`（18） | **0（不动）** | 新符号全进现有 curated 子路径 |
| `config.fields`（125） | R2 proxy 档位 +R3 固化开关 ≤ +4 | 归入 sandbox/memory 现有语义段 |
| `core.turnWiringFields`（22） | R1 争取 0（ResumeCommand 走事件而非装配字段） | 超一则必须值对象化 |
| `errors.unknownSites`（265） | 新增错误全带语义码 | 棘轮只降不升不受影响 |

红线：默认以同轮对冲守住预算。确需上调时必须按仓库编码宪法记录旧值不可达的技术原因、实际指标与提交；仅写「新增需求代码」不构成通过证据。历史 --force 上调属于显式例外，不得据此声称满足原文的零增长约束；功能验收仍以真实入口机检为准。

## 6. 顺序与提交

docs(research) 注册本文 → R1（interrupt/resume，其他需求的桥）→ R2（出口代理）
→ R4（MCP V2，依赖 R1 桥接 MRTR）→ R3（memory tool）→ R5（评测曲线）→
次线按需。每步一个 conventional commit，`npm run verify` 全绿看完整尾部输出。

## 7. 诚实边界

- 调研截至 2026-12-07；MCP V2 / A2A v1.0 / OTel GenAI 均处早期（Development/Beta），接口可能再变——V2 矩阵测试就是为此设计的对冲。
- R2 受管代理可在本机启动；`--egress` canary 用真实 curl 验证 HTTP/CONNECT 白名单拒绝，缺少 curl 即失败。代理凭证仅支持绝对 URI HTTP/HTTPS 中转，透明 CONNECT 不终止 TLS，对有代理凭证的目标拒绝此通道。OS 强制路由不在已实现覆盖面内。
- R3 本次采用回合收尾自动触发、有界等待固化后再最终落盘，保证效果事件不丢尾；这会增加启用固化时的回合响应时间，尚非独立后台守护进程。此口径取代正文“不占交互延迟”的目标描述。
- R1 的跨进程恢复依赖宿主用持久 StoragePort；内存存储只支持进程内恢复——文档须写明，不夸大。
- R5 时间窗生产者已接入长任务回执；未标注 humanMinutes 的任务不计量，本次没有补造标注或运行真实模型 A/B。阈值口径沿用 METR，但本仓 fixture 数值不可与榜单横向比较。
- 外部数据（84% 降弹窗、+39% 记忆增益等）为厂商自报，本文只作方向参考不作验收依据。
