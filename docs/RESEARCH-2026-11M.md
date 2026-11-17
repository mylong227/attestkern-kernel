# 2026-11 预研 M：R14 升级方案（安全纵深 + 轨迹评测轮裁决）

> 依据 [RESEARCH-2026-11L.md](RESEARCH-2026-11L.md) §0 的 R14 候选 + 2026-11-18 外部前沿
> 调研（24 次检索/抓取：OpenAI Safe Url 与链接外发论文、Invariant Toxic Flow、Multi-CaMeL
> arXiv:2610.05640、Bhuiyan 感染曲线度量、LangSmith trajectory-evals、agentevals 开源
> 参照、MCP 2026-07-28 changelog 等）。每条方向按「证据 → 设计 → 验收 → 风险」写。

## 0. 一页结论

| # | 方向 | 内部证据（代码深查） | 外部对照 | 本轮裁决 |
| ---- | ---- | ---- | ---- | ---- |
| 1 | **CapFlow `require-approval` 确认门落地** | `CapFlowPolicy` **已是** source∧sink 声明式裁决表（M59），但 `require-approval` 动作 v1 按 deny 落地（枚举预留，PLAN-R4 §2.1）；消费点 `StepToolExecutor.assessCapflow` 只有二态 | OpenAI Safe Url（confirm-or-redirect 二选一）；Microsoft RequestPort 式 HITL；GhostJacking（裁决须与执行原子绑定入链） | **M99 做**：三态裁决 + 走既有 ApprovalPort（callId 归属 AAT）；「挂起/事件重放」全量 deferred 语义列 R15 |
| 2 | **污点跨委托传播（capflow 进子代理）** | 子代理层（`src/kernel/subagent/*` + `SubagentPortsShape`）**零 capflow 引用**——委托边界完全在执法面外；父台账不继承（Agent 构造私有） | Multi-CaMeL boundary laundering（MultiAgentDojo ASR 12.9%→0%）；Anthropic 编排层最薄弱；感染曲线度量（Bhuiyan 逐跳衰减） | **M100 做**：configFactory 单点构造共享 assessor（树级台账=污点双向传播）→ seed → 工厂透传 → Agent 复用；「每跳 ASR 曲线」与双通道契约列 R15 |
| 3 | **确定性轨迹评测器（eval:trace）** | 事件流已是 trace 源（event sourcing）；`reliabilityReport` 只有 run 级（pass^k）；eval:longtasks 只测任务成败不测过程质量 | LangSmith run/trace/thread 三层 + agentevals `TrajectoryMatchEvaluator`（TS 开源蓝本）；业界共识：规则型 100% 确定性 + LLM-judge 抽样 | **M101 做**：`TraceFold`（事件流→轨迹投影）+ `TrajectoryRules`（步数上界/工具白名单/调用指纹循环检测/错误率上界，`{key,score,comment}` 统一 schema）；参考轨迹匹配组合子、LLM-judge 抽样与 OTel 投影列 R15 |

**明确不做（本轮，登记 R15 候选）**：
- **MCP 2026-07-28 增量**（`input_required` MRTR / `Mcp-Method`+`Mcp-Name` 头路由 /
  `CacheableResult` ttlMs+cacheScope / `server/discover`）：传输层工程，与 M99 确认门
  同构但需独立 profile；`input_required` 的 requestState 完整性要求可用现有 Ed25519/JCS
  满足——R15 独立轮。
- **Multi-CaMeL 双通道子代理契约**（`{message, variables}` + instruction-channel
  integrity）：子代理调用协议变更（工具 schema + 上下文投影），影响面大——R15。
- **感染曲线评测（eval:propagation）**：金丝雀逐跳 ASR 需多代理实验拓扑——R15。
- **CaMeLoT 静态计划验证 / typed obligations**：成本高，观察项。
- **MSB/MCPTox 基准接入**：抽「工具名称冲突/影子化」子集（注册时 fail-closed 检测）
  可并入后续 MCP 对齐轮。

## 1. 外部前沿快照（2026-11，关键机制）

### 1.1 确认门与外发

- **OpenAI Safe Url**（2026-01/03）：注入 = source × sink 联合问题；URL 级精确判定
  （独立索引见过=安全，动态生成=不安全），命中后「展示内容请求确认」或「拦截+指示
  改道」；明确拒绝域名白名单（防重定向/告警疲劳）；用户显式输入豁免 = 会话观察集。
- **GhostJacking**（2026）：被拦截请求可被劫持重投——**拦截点与执行点必须绑定完整性**
  （裁决含请求规范哈希入链）。本仓审批审计已带 callId + 请求摘要（`rememberDigest`）。
- **Invariant Toxic Flow**：source/sink 三轴分类学（trust/sensitive/exfil）+ lethal
  trifecta 风险模型；工具声明缺失 = fail-closed 归最高危档。

### 1.2 多代理污点

- **Multi-CaMeL**（arXiv:2610.05640）：boundary laundering 是多代理注入的核心失败模式
  （父把工具输出嵌进给子代理的指令，污点被当可信输入）；双通道（指令/数据）+
  instruction-channel integrity 使 MultiAgentDojo ASR 12.9%→0.0%，utility 损失 ~3.2 点。
- **Bhuiyan 感染曲线**：金丝雀逐跳 ASR（31.1%→14.8%→8%），防御生效判据 = 曲线单调衰减。
- **Anthropic 实践**：子代理独立上下文限爆炸半径；编排层（结果拼回父上下文）是最薄弱环节。

### 1.3 轨迹评测

- **LangSmith trajectory-evals**：run/trace/thread 三层；轨迹判定 = 实际轨迹须覆盖参考
  轨迹的工具调用（match mode 决定额外调用是否放行）。
- **agentevals**（开源 TS）：match mode 四档（strict/unordered/subset/superset）+ 工具
  参数比对独立可配 + `{key, score, comment}` 统一 schema——直接对标。
- **分层共识**（Openlayer/Arize）：规则型检查对 100% 轨迹确定性执行，LLM-judge 只抽样；
  循环检测用**调用指纹**（同工具+同参数重复）而非单纯步数上限。

## 2. 内外映射总表

| 外部机制 | 本仓对应 | 状态 |
| ---- | ---- | ---- |
| source∧sink 联合裁决表 | `CapFlowPolicy`（M59，声明式规则表） | ✅ 结构已在，require-approval 缺口 → M99 |
| confirm 三态（allow/confirm/block） | 二态（blocked:true/false） | ❌ → M99 |
| 裁决-执行原子绑定（防 GhostJacking TOCTOU） | 审批审计 callId + 请求摘要（`rememberDigest`） | ✅ 已实现（M99 复用） |
| HITL 无 UI 建模（RequestPort） | ApprovalPort + EscalationPort + DenyApproval fail-closed | ✅ 同步档已有；挂起/重放 → R15 |
| 污点跨边界传播（boundary laundering 防御） | 子代理层零 capflow 引用 | ❌ → M100 |
| 感染曲线度量 | 无 | ❌ R15 |
| 双通道子代理契约 | 无（子代理单信道） | ❌ R15 |
| run/trace/thread 轨迹评测 | reliabilityReport 只 run 级 | ❌ trace 级 → M101 |
| 轨迹匹配四档组合子 | 无 | ❌ R15（M101 只做规则四件套） |
| 调用指纹循环检测 | LoopGuard（exact-repeat 语义已有，针对步级） | ◐ 轨迹级指纹 → M101 |
| MCP input_required / 头路由 / CacheableResult | 2025-06-18 双栈 + 无状态协商探针 | ◐ R15 |
| OTel GenAI 投影 | 无 | R15 |

## 3. 本轮三方向的证据→设计→验收

### 3.1 M99 require-approval 确认门

- **证据**：`CapFlowPolicy` 枚举预留 `require-approval`（PLAN-R4 §2.1 升级路径）但按
  deny 落地；外部三方（OpenAI/Invariant/MS HITL）共同指向 confirm 三态。
- **设计**：`CapFlowDecision` 增 `requireApproval?: boolean`（**enforce 档**命中
  require-approval 规则时置位；off/shadow 不置位——review-r14 P1-3 裁决：实现与本文
  初稿「shadow 也置位」矛盾，最终口径 = 行为面 enforce-only + **观测面新增
  `action?: CapFlowAction` 字段两档都带**（shadow 据此可回答「若切 enforce 的确认/
  拦截量」，信号不丢且零行为影响））；`StepToolExecutor.assessCapflow` 三态——
  require-approval 时构造 `ApprovalRequest`（**真实 target**（`ToolTargets.of`，与门禁
  同口径——review-r14 P1-1：策略句会让 RuleApproval 命令条件规则系统性失配）、callId、
  args、`source: 'capflow-confirm'`（旁路 CachedApproval——review-r14 P1-2：否则
  per-call 确认被缓存退化为 per-rule 一劳永逸放行））走 `deps.approvals.decide`：
  allow ⇒ 放行（既有 approvalObserver 落审计）、deny ⇒ staged 拒绝
  （CAPFLOW_APPROVAL_DENIED）。**裁决-执行绑定**：rememberDigest/forgetDigest 用
  try/finally 配对 + observer 调用包 try/catch（review-r14 P2-2）。**双审批语义**
  （review-r14 P2-1 钉板）：确认放行后调用继续走门禁审批（各问一次）= 防御纵深既定
  语义。
- **验收**：`m99-capflow-confirm-gate`——三态机检 + 单测（5 例 e2e：策略级三态 / allow
  放行且审批带 callId+args+真实 target 入链（双请求钉板）/ deny 拒绝 / 审批端口异常
  fail-closed / AutoApproval 自动放行）。
- **风险**：审批端口在 headless 缺省 DenyApproval ⇒ require-approval 在缺省装配下拒绝
  （fail-closed 语义正确：无审批人 ⇒ 不放行）。

### 3.2 M100 污点跨委托传播

- **证据**：`src/kernel/subagent/*` 与 `SubagentPortsShape` 零 capflow 引用——子代理完全
  在执法面外；父台账是 Agent 私有（`agent.ts:158`），树内无共享。
- **设计**：`configFactory` 把 CapFlow assessor 构造**上移到装配点**（mode 配置时单点
  构造一个 `CapFlowPolicy`+`CapabilityLedger`）→ (a) 挂到 runtime（`OmniHarnessRuntime`
  增 `capflowAssessor?`），Agent 构造改为**优先复用 runtime 提供的实例**；(b) 进
  `SubagentPortSeed`（增 `capflowAssessor?`）→ `SubagentRuntimeFactory` 透传到子代
  runtime → 子代 Agent 复用同一实例。**共享实例 = 树级台账**：父的能力集对子可见
  （injected-untrusted 跨边界传播），子的 observe 也写同一台账（感染双向——子代理发现
  不可信内容，整树升级）。诚实边界：这是「执法面闭合 + 传播」，不是 Multi-CaMeL 的
  双通道契约（R15）；worktree 隔离不受影响（安全态 ≠ 工作区态）。
- **验收**：`m100-capflow-delegation`——机检（seed/工厂/runtime/Agent 四点）+ 单测
  （父 injected-untrusted ⇒ 子代理 capflow 命中规则拒绝 / 子代理 observe 污染共享台账 /
  capflow off 或未配置 ⇒ 全链 undefined 零行为）。
- **风险**：子代理并发写共享 Set（CapabilityLedger.capSet）——JS 单线程 + Set add 幂等，
  无竞态。

### 3.3 M101 确定性轨迹评测器

- **证据**：事件流即 trace 源（model-visible means logged）；run 级已有（pass^k），
  trace 级过程质量无测量面。
- **设计**：`kernel/eval/trajectoryScorer.ts`——`TraceFold.fold(events)`（SessionEvent[]
  → 有序工具调用投影：name + 参数 JCS 摘要）+ `TrajectoryRules.apply(trajectory, rules)`
  四件套：maxSteps 上界 / 工具白名单（off 缺省） / 调用指纹循环检测（同 name+摘要重复
  > 阈值） / 错误率上界；输出 `TrajectoryVerdict`（findings: `{key, score, comment}[]`
  + passed）。脚本 `scripts/evalTrace.mjs`（`npm run eval:trace -- --log <jsonl>`，消费
  会话事件日志；mock 事件流夹具内嵌）。诚实边界：不含 LLM-judge（模型中立 + 零凭据），
  参考轨迹匹配（四档组合子）列 R15。
- **验收**：`m101-trace-eval`——机检（类/脚本/判据文件）+ 单测（指纹循环命中 / 白名单
  命中 / 步数超限 / 干净轨迹 0 findings / 事件流空 = 如实 absent）。
- **风险**：事件流形状——`SessionEvent` 的 tool_call 事件含 name 与 callId，参数在
  payload？需要核（fold 只消费稳定字段）。

## 4. 实测与数字回填（M101，2026-11-18）

`npm run eval:trace -- --demo`（内嵌含指纹循环的 mock 事件流，零凭据）：calls=5，steps ✅（5/50）、**loop-fingerprint ❌（shell.run#…×4 > 阈值 3）**、error-rate ✅（0.80 上界内）——退出码 1（违规语义）。指纹循环检测在合成轨迹上按预期命中。

**review-r14 P3-10 诚实登记**：M100 把策略文件加载校验从 Agent 构造期前移到 ConfigFactory.build 期——无效 policyPath 现在建配置时即抛（更 fail-closed，方向正确），属未声明的行为微变，随本轮修正声明。

## 5. 来源清单

- OpenAI: Designing agents to resist prompt injection（2026-03）；AI agent link safety
  （2026-01）+ Preventing URL-Based Data Exfiltration 论文
- Invariant Labs: Toxic Flow Analysis；MCP-Scan；WhatsApp MCP 外发 PoC
- Microsoft Agent Framework: Workflows human-in-the-loop（RequestPort 模式）
- Multi-CaMeL（arXiv:2610.05640）；CaMeL（arXiv:2503.18813）；CaMeLoT（arXiv:2609.18674）
- Bhuiyan: Attenuation, Not Amplification（感染曲线度量）
- AgentWorm（arXiv:2605.02812）；MCP Security Bench（arXiv:2510.15994，ICLR 2026）；
  MCPTox（arXiv:2508.11025）；AutoDojo（arXiv:2606.15057）
- GhostJacking（thecyberdef.com）；Springer 跨层传染（s42400-026-00628-w）
- LangSmith trajectory-evals；langchain-ai/agentevals；Langfuse；Braintrust；
  Openlayer/Arize 分层评测共识；OTel GenAI semconv
- OWASP LLM Prompt Injection Prevention Cheat Sheet
