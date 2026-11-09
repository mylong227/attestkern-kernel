# 2026-11 复检与前沿调研：从「可审计」到「可证明的授权执行」

> **性质**：调研底稿，不是路线图。候选里程碑须先经用户裁决，才进 [ROADMAP.md](ROADMAP.md) 的状态账。
> **时点**：2026-11-09；工作树 `0.1.0-alpha.16`（HEAD `13d7857`）。
> **方法**：仓库实测（直接跑门禁 + 读关键实现）＋ 外部标准/行业调研/ GitHub API 观测。
> 外部信息全部标日期与来源；**厂商预测、单份问卷、草案文本都不当既成事实**。
> **证据等级**：`[实测]` 本仓可复现；`[标准草案]` IETF I-D，未获 IETF 背书；`[行业调研]` 单份报告；
> `[GitHub 观测]` 2026-11-09 API 快照；`[推断]` 基于以上证据的判断，不是事实。
>
> **实施进度（2026-11-09，闭环）**：M32 AAT 决策级审计、M33 CTA 上下文污点隔离、M34 效果日志、
> M35 Agent Skills 规范字段、M36 AAT 单次授权、M37 可衰减委托链、M38 MCP Skills 扩展、
> M39 MCP Tasks 扩展、M40 记忆治理/可靠性回执、M41 CTA 的 MCP 服务端互操作、M42 委托链工具层
> 接线已全部落地并计入 ROADMAP（39 里程碑 / 99 判据）。
> **保留边界**（非目标缺口，已在各文档写明）：CTA 客户端主动发送 `_meta.ctxIsolation`、
> 委托令牌自动签发/执行期再验签/`maxCalls` 扣减、记忆自动准入与报告自动进审计包。

---

## 0. 一页结论

1. **项目本体是健康的，强项比文档写得更强**：60 个顶层符号、1,123 个源文件、回执链 / Merkle 证书 /
   审计包 / 选择性披露 / RFC 3161 证书链 / 失败关闭门禁全部在位；直接可跑的
   `boundary` / `arch` / `wiring` / `maturity` / `style` / `api` / `view` / `doc` 门禁全绿 `[实测]`。
2. **市场矛盾不是「能不能做 Agent」，而是「敢不敢把权限交出去」**：McKinsey 2026 调研显示
   44% 企业已全组织部署 AI，但只有 37% 认为 AI 对 EBIT 有正贡献、6% 是高效能者；
   Optro 的 417 位 GRC/审计负责人中，34% 承认**执行过错误的 Agent 决策**、30% 见过 Agent 越界动作、
   46% 花更多时间复核 AI 输出 `[行业调研]`。这与本仓的「可审计 + fail-closed」定位正面对齐。
3. **监管时点后移，但义务没有取消**：欧盟 AI Act 经 Regulation (EU) 2026/1744 分阶段实施——
   2026-12-02 透明度/标识，2027-12-02 Annex III 高风险，2028-08-02 嵌入产品高风险；
   Art. 12 的自动日志义务仍是硬要求 `[标准草案/法规]`。
4. **标准窗口正在打开，而且恰好是「授权 + 审计」这一层**：IETF 的
   Agent Audit Trail（AAT -09，2026-10-26）、Rule Provenance（2026-10-11）、
   WIMSE 的 Agent 身份/委托/授权证据/上下文污点隔离（2026-10/11 一批草案）、
   SCITT（RFC 9943，2026-04）都在同一时间成熟。**本仓已有的 JCS + Ed25519 + Merkle + 回执链，
   是少数能直接长成这些标准形状的底座。**
5. **GitHub 前沿从「框架」转向「harness + 证据」**：skills 生态出现 19–32 万星量级的仓库；
   durable execution（Conductor / Trigger.dev / Hatchet）、context 卸载（context-mode）、
   独立 Agent 审计（iFixAi）、可自托管的「own / approve / audit」运行时（OMA）同时起量
   `[GitHub 观测]`。最接近的同型产品 OMA 强在产品和 DX，**弱在密码学证明深度**——这正是本仓的护城河。
6. **升级建议不是「再加一个工具」，而是三件事**：
   - **AAT 决策级审计**：把「工具调用了」升级为「谁授权、依据哪版策略、执行前是否被批准」；
   - **CTA 上下文污点隔离**：把提示注入防护从「字符串匹配、默认关闭」升级为「可签名、可执行前拦截」；
   - **可衰减委托链 + 效果日志**：把多 Agent 委派与崩溃恢复从「进程内约定」升级为「离线可验、失败关闭」。
   三者共享现有 JCS / Ed25519 / Merkle / 回执链，不增加顶层 60 符号。
7. **但有一个战略提醒**：D90 北极星仍是「0 个外部反馈」。如果目标是**外部验证**，
   先做「发布 + Agent Skills/MCP 互操作 + 一条命令可跑」的采用面，可能比再做一层内部证明更划算。
   建议一个季度内「一条护城河里程碑 + 一条采用面里程碑」并行，而不是连续做四个深水区。

---

## 1. 项目复检

### 1.1 实测事实

| 项 | 事实 | 证据 |
| --- | --- | --- |
| 版本 | `0.1.0-alpha.16`；CHANGELOG 顶条同版 | `package.json` / `CHANGELOG.md` `[实测]` |
| 公开面 | 顶层 60 / 60；新增走子路径 | `node scripts/apiSurface.mjs` `[实测]` |
| 分层 | 1,123 文件；运行时环 0；跨层违规 0；14 个入口 | `node scripts/archCheck.mjs` `[实测]` |
| 边界 | contracts 零反向依赖、protocols 单一支撑面 | `node scripts/boundaryCheck.mjs` `[实测]` |
| 接线 | 336 个入口；可达 145,413 行；不可达 6 文件 / 1,621 行；零入边全落账 | `node scripts/wiringCheck.mjs` `[实测]` |
| 成熟度 | 68 条证据可收集；67 个 L1+ 徽章带证据；0 个 L0-unverified | `node scripts/maturityCheck.mjs` `[实测]` |
| 风格 | `src` 零 `function`、零 `console.log`；`scripts` 零 `function` | `node scripts/styleCheck.mjs` `[实测]` |
| 测试规模 | README 声明 248 文件 / 1200 用例；静态扫描 248 文件 / 1,189 条用例声明（下界校验通过） | `node scripts/docCountsCheck.mjs` `[实测]` |
| 沙箱 | 默认探测 OS 级隔离；非 strict 落 `PolicySandbox` + warn；`OMNI_SANDBOX_STRICT=1` 才启动失败 | README / `SandboxManager` `[实测]` |

> **关于 `npm run plan:check` 的 5 个红项**：本会话在 DSH Windows 沙箱内运行，`planCheck` 通过
> `child_process` 带管道调用 `boundary/maturity/wiring/arch/longTasks`，触发沙箱的
> `EPERM`（这是已文档化的命名管道边界，不是项目失败）。其中 4 项**直接执行脚本全绿**（上表）；
> `m24-fixtures-rebuilt` 因同样原因无法自检，记为**未判定**。不要把这 5 项当成代码回归。

### 1.2 已有资产：升级的起点

| 资产 | 位置 | 为什么值钱 |
| --- | --- | --- |
| JCS 规范化 + 深度护栏 | `src/kernel/receipts/jcs.ts` | 与 AAT / WIMSE / SCITT 的规范化口径同源（RFC 8785） |
| 回执链 + 尾摘要 | `src/kernel/receipts/receiptChain.ts` | 动作级、单 issuer 线性链；已解决异步签名的并发线性 |
| 事件 Merkle + 执行证书 | `eventMerkle.ts` / `executionCertificate.ts` | 运行级完整性、包含证明、回执尾绑定 |
| 审计包 / 选择性披露 / 交付编码 | `auditBundle.ts` / `disclosurePack.ts` / `auditDelivery.ts` | 单文件离线交付、最小披露、压缩/加密/分片 |
| RFC 3161 锚定 + 证书链 | `anchors/rfc3161Verifier.ts` | 外部时间戳；已有 DER 解析与链校验 |
| Ed25519 身份 | `agentIdentityPort.ts` + `Ed25519AgentIdentity` | 已有签名/验签/任务断言；AAT 接受 Ed25519 |
| 门禁 / 审批 / 沙箱 | `stepToolExecutor.ts` / `ApprovalPort` / `SandboxPort` | 执行前拦截点已经存在，缺的是「把决策写成证据」 |
| 注入 / 来源 / 意图护栏 | `promptInjectionGuard.ts` / `provenanceTracker.ts` / `toolIntentPolicy.ts` | 已有来源分级、污点片段、意图分类；缺「密码学绑定 + 默认执行」 |
| 记忆 | `adapters/memory/` | 长期事实、时序图、间隔重复、时间衰减、AES-GCM |
| 评测口径 | `eval/abMetrics.ts` / `longTaskCatalog.ts` / `longMemEval.ts` / `injectionMetric.ts` | pass@k / pass^k / tokensPerSolved、机械验收、注入度量 |
| 可观测 | `observability/genAiSemconv.ts` | 已对齐 OTel GenAI semconv 1.44（Development 面，保留旧键） |
| 协议 | `protocols/mcp/` | 已实现 MCP 2026-07-28 无状态、`server/discover`、MRTR、`subscriptions/listen` |

### 1.3 缺口：按「证据 / 身份 / 执行」三轴

| 轴 | 缺口 | 现状证据 | 后果 |
| --- | --- | --- | --- |
| 证据 | 没有**执行前决策记录** | `EventType` 只有 `tool_call/tool_result/...`，没有 `decision/approval/delegation/escalation/heartbeat/tombstone` | 只能证明「动作发生过」，不能证明「动作被允许过」；AAT 的核心正是后者 |
| 证据 | 没有**策略快照** | `RunManifest` 有 `toolHash`/`promptHash`，无 policy snapshot | 事后改规则无法被检出；Rule Provenance 无法回答「当时哪版规则在生效」 |
| 证据 | 没有**principal（授权主体）** | `AgentIdentityClaims` 只有 `agentRuntimeId/taskId/timestamp` | 无法绑定「谁授权了这次运行」；AAT -09 已把 `principal` 设为必填 |
| 证据 | 没有 AAT 形状的导出/复核 | 审计包是本仓私有 schema | 收证方（审计/监管/客户）无法用标准工具消费；跨厂商不可比 |
| 身份 | 只有自签断言，没有委托链 | `AgentIdentityPort.sign/verify` | 子代理/工作流的权限收窄只是进程内约定；无法离线证明「子权限 ⊆ 父权限」 |
| 身份 | 没有 trust level / 撤销 | 无 L0–L4、无 status list | 无法如实报告「这是自签还是权威签发」；无法处理吊销 |
| 执行 | 没有效果日志 / 幂等键 | `workflowRunner.resume` 只复用 `done` 步骤；`Agent.resume` 不 reconcile 悬挂 `tool_call` | 崩溃恢复可能重复副作用；长任务不可信 |
| 执行 | 没有单次授权令牌 | 审批是一次性内存决策，无持久「已用」标记 | 重放/重复执行无法在重启后拒绝；Rule Provenance §6.4（AAT profile）明确要求 |
| 上下文安全 | 污点追踪是**字符串片段匹配**，默认关闭 | `ProvenanceTracker` 类头自述「不是数据流分析」 | 改写/编码即绕过；无法证明「这段工具调用由不可信上下文诱发」 |
| 内存安全 | 记忆只有 `trust` 标注 | `MemoryFact.trust` | 写入期无准入、无逐条来源哈希、无墓碑；OWASP ASI06 的持久化投毒面仍在 |
| 协议 | MCP Tasks / Skills 扩展未实现 | `mcpServer` 无 `tasks/get` 等；skills 已解析 `name/description/tags/resources/exclusive`，缺 spec 的 `license/compatibility/metadata/allowed-tools` 与资源渐进披露 | 长任务工具只能阻塞；Agent Skills 生态的资产不能完整复用 |
| 证据产品化 | 评测资产没有进入交付物 | `eval/` 有 pass^k、长任务、注入度量，但审计包不含评测 | 买家拿到的是「日志」，不是「可靠性证据」 |

### 1.4 复检毛刺（建议先记账，不单独立项）

1. **ROADMAP 缺 M30/M31 状态账**：`CHANGELOG` 有 M31（应用侧模型探针/注入度量收编），
   `ARCHITECTURE §7.2` 也引用 M31，但 `ROADMAP` 状态账只到 M29；M30 只出现在决策日志。
   这违反「唯一规划源」的纪律，建议补两行状态账或明确记为「应用侧工作，不进内核账」。
2. **发布记录停在 alpha.9**：`ROADMAP §7` 只到 alpha.9，`CHANGELOG` 已到 alpha.16。
   发布记录应补 alpha.10–alpha.16（至少补「发布就绪 / 未 npm publish」的边界）。
3. **`plan:check` 的沙箱盲区**：建议在文档中写明「`plan:check` 需要可创建子进程的环境；
   CI 必须跑，交互沙箱内以直接脚本结果为准」，避免下一位维护者把 EPERM 误读成账实不符。

---

## 2. 社会调研：采用率上升，信任/回报缺口更大

### 2.1 采用与回报（McKinsey 2026）

McKinsey《State of AI 2026》（2026-11-01 摘要）`[行业调研]`：

| 指标 | 数值 | 含义 |
| --- | --- | --- |
| 至少一个职能定期使用 AI | 9 / 10 | 采用已不是问题 |
| 全组织部署 | **44%**（上年 38%） | 从试点走向组织级 |
| 认为 AI 对 EBIT 有正贡献 | **37%**（与上年基本持平） | 回报没有跟上采用 |
| AI 高效能者（≥5% EBIT 且影响显著） | **6%** | 大多数仍在「用」而非「赚」 |
| 十亿美元以上企业大规模使用 Agent | **40%**（上年 27%） | 大企业先跑 |
| 因运营成本（含 token）限制 AI 使用 | **1 / 5** | 成本治理是真实采购项 |
| 预计 AI 减少人头 | 39%（实际 14%） | 预期高于现实，信任赤字 |

**推断**：市场已经不缺「能演示」的 Agent；缺的是**可解释的回报、可控制的成本、可审计的权限**。
这正是本仓「证据链」应该被产品化的地方，而不是继续堆工具数量。

### 2.2 治理与信任（Optro 2026）

Optro 对 417 位 GRC / 审计 / 合规 / 安全负责人的调研（2026-10-08）`[行业调研]`：

| 指标 | 数值 |
| --- | --- |
| 执行过不准确的 Agent 决策/输出 | **34%** |
| 见过 Agent 采取非预期动作 | **30%** |
| 经历过与 Agent 相关的控制失效 | **25%** |
| 员工花更多时间复核/纠正 AI 输出 | **46%** |
| 授权 Agent 批准/拒绝交易 | 38% |
| 允许 Agent 修改控制/策略 | 34% |
| 允许 Agent 修改用户权限/访问权 | 27% |
| 已重新设计工作流以安全容纳 Agent | **9%** |

**推断**：买家的痛点不是「Agent 不够聪明」，而是「** authority without oversight**」——
权限已经交出去了，监督没有跟上。审计、审批、回滚、最小权限不是合规装饰，是采购阻断项。

### 2.3 监管：时点后移，义务未取消

欧盟 AI Act 经 **Regulation (EU) 2026/1744** 调整实施节奏 `[法规/标准草案]`：

| 时点 | 义务（按 Regulation (EU) 2026/1744 的安排，具体适用仍以官方文本为准） |
| --- | --- |
| 2026-12-02 | AI 生成内容的标识/水印等透明度义务（预计）；新增禁止事项 |
| 2027-12-02 | Annex III 高风险系统义务（生物识别、关键基础设施、教育、就业、执法、边境等） |
| 2028-08-02 | 嵌入产品并作为安全组件的高风险 AI |

关键点：**Art. 12 自动日志、Art. 14 人类监督没有取消**，只是高风险合规的**证明材料**需要更早准备。
AAT -09 明确把「pre-execution recording」作为「证明策略被执行」而不是「事后观察」；
这正是本仓可以从「事件日志」升级的位置。

### 2.4 标准窗口：一批草案在 2026-10/11 同时成熟

| 文档 | 日期 | 与本仓的关系 |
| --- | --- | --- |
| [Agent Audit Trail -09](https://datatracker.ietf.org/doc/html/draft-sharif-agent-audit-trail-09) | 2026-10-26 | 记录 schema、pre-execution、trust L0–L4、principal、Merkle batch、SCITT 锚、决策可复现 |
| [Rule Provenance -00](https://datatracker.ietf.org/doc/html/draft-piehl-agent-rule-provenance-00) | 2026-10-11 | 规则版本、策略快照、决策记录、审批/覆盖分离、独立 recorder |
| [WIMSE AIMS -01](https://datatracker.ietf.org/doc/draft-ietf-wimse-aims/) | 2026-11-02 | Agent 身份管理（WG 文档） |
| [Verifiable Attenuated Delegation -03](https://datatracker.ietf.org/doc/html/draft-asor-wimse-agent-delegation-chain-03) | 2026-10-27 | 可衰减委托链、`par_hash`、主体不变、离线验证 |
| [Context Taint Isolation -00](https://datatracker.ietf.org/doc/html/draft-durga-wimse-ctx-isolation-00) | 2026-10-29 | CTA 信封、污点格、state-mutating 的 step-up 回执 |
| [Authorization-Evidence Records -01](https://datatracker.ietf.org/doc/draft-munoz-wimse-authorization-evidence/) | 2026-07-19 | 签名授权证据记录 |
| [GILDA Agent Audit Record](https://datatracker.ietf.org/doc/draft-gilda-wimse-agent-audit-record/) | 2026 | 授权决策审计记录 |
| [SCITT Architecture (RFC 9943)](https://www.rfc-editor.org/rfc/rfc9943.html) | 2026-04 | 透明服务/签名回执/外部锚的架构 |
| [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/) | 2026 | ASI01–ASI10 风险清单 |

**重要限定**：以上除 RFC 9943 外都是 **Internet-Draft / 个人稿**，未获 IETF 背书，随时可能改。
正确姿势是「**实现一个可替换的 profile + 端口**」，不是把某一版草案当最终标准写死。

### 2.5 一个反例：不要用「40% 项目会被取消」做规划

Gartner 2025-06 的「>40% agentic AI 项目将在 2027 年底前被取消」被广泛引用；
但 2026-07 的独立分析指出，**Gartner 主文档没有披露样本、问卷或计算过程** `[行业调研/批评]`。
这不是说 Agent 一定会成功，而是说：**本仓的「证据优先」文化同样应该用在市场判断上**——
用 McKinsey / Optro 这类有方法论的数据，别用无法复核的传播数字做路线图依据。

---

## 3. GitHub 前沿：从 framework 到 harness，从 demo 到 proof

> 星标数为 2026-11-09 GitHub Search API 快照 `[GitHub 观测]`，只表示量级，不作质量背书。

### 3.1 六条线

| 线 | 代表仓库（星标量级） | 可借鉴 | 对本仓的含义 |
| --- | --- | --- | --- |
| **Agent Skills** | [mattpocock/skills](https://github.com/mattpocock/skills)（≈319k）、[obra/superpowers](https://github.com/obra/superpowers)（≈315k）、[anthropics/skills](https://github.com/anthropics/skills)（≈190k） | `SKILL.md` + 目录约定 + 渐进披露已成为分发格式；[Agent Skills 规范](https://agentskills.io/specification) 与 [MCP Skills 扩展](https://modelcontextprotocol.io/extensions/skills/overview)（SEP-2640 Final） | 本仓已有 `SKILL.md` 解析，但只认 `name/description/tags`；补全规范 + MCP Skills 是**最低成本的生态接入** |
| **Agent harness** | [bytedance/deer-flow](https://github.com/bytedance/deer-flow)（≈85k）、[ruvnet/ruflo](https://github.com/ruvnet/ruflo)（≈81k）、[affaan-m/ECC](https://github.com/affaan-m/ECC)（≈300k）、[zhayujie/CowAgent](https://github.com/zhayujie/CowAgent)（≈48k） | 长任务、子代理、沙箱、记忆、技能、消息网关被当作「harness 的器官」 | 本仓的器官齐全；缺的是**可消费的交付形态**（npm、viewer、一条命令） |
| **Durable execution** | [conductor-oss/conductor](https://github.com/conductor-oss/conductor)（≈32k）、[triggerdotdev/trigger.dev](https://github.com/triggerdotdev/trigger.dev)（≈17k）、[hatchet-dev/hatchet](https://github.com/hatchet-dev/hatchet)（≈8k）、[julep-ai/julep](https://github.com/julep-ai/julep)（≈6.5k） | 崩溃恢复、幂等、审批持久化、可重放 | 本仓 `workflowRunner` 已有 persist/resume，但**副作用不幂等**；这是长任务的真缺口 |
| **Memory / context** | [mem0ai/mem0](https://github.com/mem0ai/mem0)（≈69k）、[volcengine/OpenViking](https://github.com/volcengine/OpenViking)（≈42k）、[DeusData/codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp)（≈48k）、[mksglu/context-mode](https://github.com/mksglu/context-mode)（≈34k）、[topoteretes/cognee](https://github.com/topoteretes/cognee)（≈33k） | 记忆即基础设施；工具输出「卸载出上下文 + 可检索」；代码图谱 | 本仓有 `spill` + BM25 + 记忆，但**记忆治理/防投毒**与**工具输出检索**仍可加强 |
| **Audit / governance** | [ifixai-ai/iFixAi](https://github.com/ifixai-ai/iFixAi)（≈44k）、[open-multi-agent/open-multi-agent](https://github.com/open-multi-agent/open-multi-agent)（≈7k）、[microsoft/agent-governance-toolkit](https://github.com/microsoft/agent-governance-toolkit) | 独立审计、A–F 评分、trajectory assurance、durable approvals、离线 run viewer | 审计已是产品品类；本仓的**密码学证明**比它们深，**产品化**比它们浅 |
| **Protocol / sandbox** | [MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog)、[A2A v1.0](https://a2a-protocol.org/latest/specification/)、[trycua/cua](https://github.com/trycua/cua)（≈32k）、[wasmerio/wasmer](https://github.com/wasmerio/wasmer)（≈21k） | MCP 无状态 + Tasks/Skills/Auth 扩展；A2A Agent Card 签名/幂等；computer-use 沙箱；WASM 沙箱 | 本仓 MCP 核心已是最新；**Tasks/Skills 扩展**是明确的下一步 |

### 3.2 最接近的同型产品：OMA

[open-multi-agent](https://github.com/open-multi-agent/open-multi-agent) 的自我描述是
「Agents your organization can own, approve, and audit」；它有 durable approvals、verifiable journal、
governance floor、egress policy、离线 Run Viewer `[GitHub 观测]`。它和本仓的差异：

| 维度 | OMA | OmniKernel |
| --- | --- | --- |
| 定位 | 自托管 TypeScript Agent runtime + 产品化 CLI/Viewer | 可嵌入内核，应用只是壳 |
| 审计 | Run journal + `verifyRun()`，**明确不证明 journal 未被编辑** | 回执链 + Merkle 证书 + 审计包 + 选择性披露 + RFC 3161，**可检出篡改** |
| 审批 | Durable approvals（持久化、重启续跑） | 审批端口 + 工作台提问桥；**决策尚未成为一等证据** |
| 治理 | 声明角色/顺序 + `governanceConclusion` | RBAC + supervisor + 完成闸门 + 证据台账 |
| 生态 | npm 包、脚手架、Viewer、用户案例 | 60 符号、子路径、`OmniKernel.create()`、示例；**未 npm publish、外部反馈 0** |

**判断**：OMA 证明了这个品类有需求；本仓的差异化不应是「也做一个 viewer」，
而是「**同样好用的前提下，只有本仓能给出可离线复核的密码学证明**」。但前提是「同样好用」——
所以采用面（发布、Skills、MCP 扩展、一条命令）不能一直欠账。

### 3.3 技术判断

1. **Harness 化**：竞争单位从「模型/框架」变成「上下文 + 工具 + 记忆 + 沙箱 + 子代理 + 技能 + 评测」的组合。
   本仓的器官最全，应该卖「组合后的确定性」，而不是单点工具。
2. **证明化**：durable、auditable、identity-bound 从加分项变成准入项。
   日志不够，要能回答「谁授权、依据哪版规则、执行前是否批准、副作用是否只发生一次」。
3. **上下文工程化**：skills/渐进披露、压缩、前缀缓存、工具输出卸载，都是「把 token 花在刀刃上」。
   本仓在压缩/前缀/工具暴露上很强；下一步是**上下文污点的密码学绑定**，而不是再写一个压缩器。
4. **委托链化**：单 Agent 走向「Agent 链」，权限必须逐跳衰减、主体不变、离线可验。
   WIMSE 一批草案都在解决这个；本仓的 `subagentToolScope` 只是进程内收窄。
5. **证据标准化**：AAT / SCITT / WIMSE 的共同点——**把审计从私有 JSON 变成可跨厂商复核的声明**。
   这是本仓最值得投入的标准接口。

---

## 4. 差距矩阵

### 4.1 对照 OWASP Agentic Top 10（2026）

| 风险 | 本仓现状 | 判定 |
| --- | --- | --- |
| ASI01 Agent Goal Hijack | `PromptInjectionGuard`（默认关）+ `ProvenanceTracker`（默认关，字符串匹配）+ 规划守卫 | **部分**：有工具，缺默认执行与密码学绑定 |
| ASI02 Tool Misuse | `ToolGate` + 审批 + 沙箱 + `ToolIntentPolicy`（默认 shadow）+ RBAC | **较强**：执行前门禁齐全；缺「意图 → 效果类」的标准映射 |
| ASI03 Identity & Privilege Abuse | Ed25519 自签断言 + RBAC + 审批 | **部分**：没有委托链/衰减/trust level |
| ASI04 Agentic Supply Chain | 插件静态扫描/签名、技能签名、MCP 服务器信任档 | **部分**：缺 MCP 工具清单钉定/rug-pull 检测、SBOM |
| ASI05 Unexpected Code Execution | OS 沙箱探测、`PolicySandbox`、WASM 执行器、worker 隔离 | **较强**：但非 strict 时是「裁决不是隔离」，已如实披露 |
| ASI06 Memory & Context Poisoning | `MemoryFact.trust` + 记忆档注入阈值 | **弱**：无写入准入、逐条来源哈希、墓碑 |
| ASI07 Insecure Inter-Agent Comms | 子代理进程内、A2A 已移除 | **缺口**：无签名委托/互认 |
| ASI08 Cascading Failures | 熔断、LoopGuard、监督内核、预算、取消 | **强** |
| ASI09 Human-Agent Trust Exploitation | 审批 + `ask_user`；审批请求带 args | **部分**：缺审批理由/风险摘要/防审批疲劳 |
| ASI10 Rogue Agents | supervisor、cancel/close、沙箱 | **部分**：缺外部 kill switch/心跳/独立 recorder |

### 4.2 对照前沿能力

| 能力 | 本仓 | 前沿 | 差距性质 |
| --- | --- | --- | --- |
| 上下文组装/压缩/前缀缓存 | 强（repo map / BM25 / 压缩确定性 / prefix reuse） | 继续卷「context engineering」 | 领先，不需要大改 |
| 工具面 | 37/45 工具 + MCP + LSP + browser + media | tool search / code mode / MCP apps | 中；工具发现已有，缺「代码编排工具」 |
| 记忆 | 长期事实 + 时序图 + 衰减 + 加密 | memory OS / 图记忆 / 治理 | 中；缺治理与评测闭环 |
| 审计 | 回执/Merkle/证书/包/披露/锚 | AAT / SCITT / WIMSE | **强但形状私有**；标准化是最大增量 |
| 身份 | 自签断言 | Agent Passport / 委托链 / 信任等级 | **弱**；需要补 |
| 执行恢复 | 工作流 persist/resume；会话 resume | durable execution / 幂等副作用 | **弱**；需要补效果日志 |
| 提示注入防护 | 规则扫描 + 片段污点（默认关） | CTA / CaMeL / IFC / dual-LLM | **中**；CTA 是可执行的最小闭环 |
| 协议 | MCP 2026-07-28 核心；ACP/AG-UI | MCP Tasks/Skills/Auth；A2A v1.0 | **中**；扩展缺失 |
| 评测 | pass@k/pass^k、长任务、注入度量 | 外部基准 / 可靠性报告 / 成本 | 中；资产有，未产品化 |
| 可观测 | OTel GenAI semconv 1.44 | 统一 GenAI traces / evals | 中；已对齐，缺「审计 ↔ trace」绑定 |

---

## 5. 升级候选（按价值/风险排序）

> 约束：顶层 60 不扩容；新能力走子路径；先端口后实现；每个里程碑一个判据 + 一条证据；
> 默认 fail-closed；**不引入新的第三方运行时依赖**（现有 `yaml/jose/zod/MCP SDK` 可用）。

### 5.1 P0：AAT 决策级审计（候选 M32）

**为什么现在**：本仓最强的是「动作级回执」，但监管/采购要问的是「**它当时被允许吗**」。
AAT -09 把这个问题拆成可实现的字段：`principal`、`record_phase: pre_execution`、`decision`、
`policy_ref/snapshot`、`trust_level`、`session_hash`、`heartbeat`、`tombstone`。
本仓已有 JCS / Ed25519 / Merkle / 回执链，**不需要重造密码学**，只需要把门禁决策写成证据。

**做什么**（三项，可独立提交）：

1. **决策记录（pre-execution）**
   - 新事件类型（或 `system` 子类型，先避免破坏 `EventType` 联合）：`decision` / `approval` / `heartbeat` / `tombstone`。
   - `DecisionRecord = { decisionId, sessionId, toolCallId, toolName, requestDigest, policySnapshotHash,
     result: 'allow'|'deny'|'require_approval'|'no_rule'|'unavailable', defaultApplied, failClosed,
     evaluatorId, decidedAt, principal }`。
   - 在 `StepToolExecutor` 调用 `gate.gate()` 之前写 `decision`（pre），执行后写 `tool_result`（post）；
     拒绝/升级必须 pre；审批请求/回答/覆盖分别成记录，禁止事后合并。
2. **策略快照（Policy Snapshot）**
   - `PolicySnapshot = { schemaVersion, rules: [{ ruleId, ruleVersion, kind, digest, effectiveFrom }],
     snapshotHash }`；规则来源：审批规则、RBAC 角色、沙箱 profile、工具暴露模式、意图策略、注入阈值、记忆信任策略。
   - `RunManifest` 增 `policySnapshotHash`；策略变化写 `lifecycle/configuration_change` 事件；
     任何 `decision` 绑定当时的 snapshot；snapshot 变化后旧授权失效。
3. **AAT 导出/复核**
   - `AatExport.build({ events, receipts?, certificate? })` → AAT 记录数组；
     `AatExport.verify(records, trust)` → 问题码（`PRINCIPAL_MISSING` / `PRE_EXECUTION_MISSING` /
     `SNAPSHOT_MISMATCH` / `AUTHORIZATION_REUSED` / `CHAIN_BROKEN` / ...）。
   - 复用 `eventMerkle` 做 `session_hash` / Merkle batch；复用 `rfc3161` 做外部锚；
     `SCITT` 只留 `AuditAnchorPort`（宿主接透明服务），不把运维塞进内核。
   - 记录签名用现有 Ed25519/JOSE；AAT -09 接受 Ed25519，且已支持 `signer_kid`。
4. **单次授权 + 幂等键**
   - `AuthorizationToken = { id, decisionId, requestDigest, snapshotHash, validUntil, usedAt? }`；
     执行前持久化 `usedAt`（JSONL/SQLite），重启后重放即拒。
   - `ToolContext` 增 `idempotencyKey`（由 `decisionId` 派生），HTTP/DB 类工具可选透传；
     不承诺外部系统「恰好一次」，如实记「at-most-once where supported」。

**落点**：`contracts/ports/receipts/`（新端口/类型）+ `kernel/receipts/aat*`（实现）+
`src/receipts.ts` 或新 `src/aat.ts` 子路径 + `tests/contract/aat*.test.ts` + `docs/AAT.md`。
**判据**：AAT 子集 conformance（用草案字段 + 自建向量）；变异矩阵（改请求/删决策/改快照/复用授权/
删尾记录）全检；`plan:check` 新条目；审计包旧路径不回归。
**工作量**：30–40 h（10 h/周约 3–4 周）。
**风险**：草案会变 → 用 `schemaVersion` + 字段映射层隔离；不要一次做 tombstone/PQ/硬件证明。

### 5.2 P0/P1：CTA 上下文污点隔离（候选 M33）

**为什么现在**：提示注入是 Agent 上生产的头号阻断项；本仓的 `ProvenanceTracker` 是字符串匹配、
默认关闭，只能算「下限」。WIMSE 的 Context Taint Isolation 草案给出了一个**可实现、可签名、
可执行前拦截**的形状，而且与 AAT 的 `principal` / `step-up receipt` 正好拼在一起。

**做什么**：

1. **污点格 + 上下文 Merkle**
   - `TaintLevel = 'TRUSTED_ONLY' | 'MIXED_TAINT' | 'UNTRUSTED_INGESTED' | 'QUARANTINED'`；
     来源映射复用 `ToolOutputTrust`（external / memory / file / local / unknown）。
   - 一旦摄入不可信来源，本 context epoch 内**单调不降**；压缩/清空上下文时开新 epoch 并记录边界。
   - `dataPlaneMerkleRoot` 对「当前上下文中的有序 JCS 化数据块」建 Merkle（可复用 `eventMerkle` 的域分离叶子）。
2. **CTA 信封 + step-up 回执**
   - `TaintAttestation = { ctaVersion, invocationId, parentTraceRef, systemPromptDigest,
     dataPlaneMerkleRoot, taintLatticeLevel, toolEffectClass, stepUpReceiptHash?, iat, exp, signature }`；
     JCS + Ed25519；MCP 走 `_meta.ctxIsolation`，HTTP 走 `Agent-Ctx-Isolation` 头。
   - `StepUpReceipt = { decisionId, requestDigest, approverId, approvedAt, expiresAt, scope, signature }`；
     由独立审批者/策略引擎签发，绑定到**具体请求**，不是「本会话已批准」。
3. **执行前拦截**
   - `ToolEffectClass` 由 `ToolIntentPolicy` 映射：`READ_ONLY` / `STATE_MUTATING` / `PRIVILEGED_ACTUATE`。
   - 规则：`STATE_MUTATING` / `PRIVILEGED_ACTUATE` 且 `taint != TRUSTED_ONLY` 时，
     必须有匹配的 `StepUpReceipt`，否则 `ERR_TAINTED_CONTROL_PLANE`（fail-closed）。
   - **先 shadow**：记录「本该拦」的证据 + 误报率，再按动作类逐步 enforce（参照 M19 的 shadow/enforce 纪律）。
   - 策略 profile 要避免「读仓库文件 → 所有写入都要审批」的不可用：工作区内写可按 scope receipt 放行，
     网络出站 / shell / git push / 凭据访问才要求 step-up。

**落点**：`contracts/ports/security/`（TaintLevel / EffectClass / Attestation）+ `kernel/security/contextTaint*`
+ `StepToolExecutor` 接线 + MCP 客户端/服务端 `_meta` 透传 + `tests/contract/contextTaint*.test.ts`。
**判据**：污点单调性属性测试；上下文 Merkle 包含证明；CTA 篡改/过期/重放；无回执必拒；
有回执但请求不匹配必拒；shadow 误报率基线；MCP 头往返。
**工作量**：25–35 h。
**风险**：误报导致不可用 → 必须 shadow + 分动作类 enforce；草案是个人稿 → 只实现可验证子集。

### 5.3 P1：可衰减委托链（候选 M34）

**为什么现在**：子代理/工作流已经是本仓的默认能力，但权限收窄只在进程内（`SubagentToolScope`），
无法离线证明「子权限 ⊆ 父权限」。WIMSE 的 delegation-chain 草案给出了 `par_hash` + 主体不变 +
单调过期 + 离线验证的完整算法，且要求 Ed25519（本仓已有）。

**做什么**：
- `DelegationToken`（JCS/JWT 子集）：`iss/sub(principal)/clientId(agent)/aud/iat/exp/jti/
  delDepth/delMaxDepth/parHash/authorityDetails/cnf?`；签名 Ed25519/ES256。
- `DelegationChain.verify(token, parent?, action?)`：验签 → `par_hash` 逐跳 → 主体不变 → 深度/过期单调 →
  权限子集（scope + 约束）→ 受众 →（可选）撤销。
- `SubagentRunner` / `WorkflowRunner` 从父 token 派生：收窄工具集、最大调用数、时间、资源前缀；
  写 `delegation` 事件 + AAT `delegation` 记录。
- `ToolGate` 执行前验证「所持 token 覆盖本次工具 + 参数约束」；缺失/过期/越权即拒。
- 不做 OAuth 授权服务器；根 token 由宿主密钥签发；留 `DelegationIssuerPort` 给外部 WIMSE/OAuth。

**落点**：`kernel/identity/` 或 `kernel/security/` + `contracts/ports/runtime/agentIdentity/` 扩展。
**判据**：衰减属性（child ⊆ parent 任意随机链）；重挂父 token 必拒；深度/过期/受众；通配 scope 边界；
子代理端到端；AAT delegation 记录。
**工作量**：25–35 h。
**风险**：OAuth 生态兼容性；先做「内部可验证子集」，不要声称完整 WIMSE 合规。

### 5.4 P1：效果日志与崩溃一致性（候选 M35）

**为什么现在**：长任务/durable execution 是明确趋势；本仓 `resume` 只恢复会话，不恢复「副作用是否已发生」。
一次崩溃后重跑 `shell`/`write`/`git push` 可能重复副作用；这与 Rule Provenance §6.4（AAT profile）
的「单次授权 + 幂等键」直接冲突。

**做什么**：
- `EffectJournal`（append-only JSONL，按 session）：`effect_intent` / `effect_result` / `effect_unknown`；
  键 = `authorizationId`（或 `toolCallId`）。
- `ToolEffectMetadata = { class: 'pure'|'idempotent'|'at_most_once'|'compensable', idempotencyKey? }`；
  写类/执行类工具必须声明；未声明按 `at_most_once` 处理。
- `resume` 时扫描悬挂的 `tool_call`：有 intent 无 result →
  - `idempotent` + 同 key → 可重试；
  - 否则 → `effect_unknown`，要求人工裁决/审批，**绝不静默重跑**。
- `run_workflow` 的 `resume` 除 `done` 步骤外，还要查效果日志；`done` 但无 result 的步骤按未知处理。

**落点**：`kernel/core/effectJournal*` + `contracts/ports/tool/` 扩展 + `ToolContext` 注 `idempotencyKey` +
`workflowRunner` 接线 + `tests/stress/` 崩溃注入。
**判据**：在每个工具边界 kill 进程（intent 前/后、result 前/后）；重复副作用检测；resume 分类矩阵；
工作流续跑；审计包中 `effect_unknown` 可见。
**工作量**：25–35 h。
**风险**：工具适配器不支持幂等 → 如实标 `at_most_once`，用审批兜底，不承诺「恰好一次」。

### 5.5 P1/P2：Agent Skills + MCP Tasks/Skills 互操作（候选 M36）

**为什么现在**：skills 已是分发格式（30 万星量级），MCP Skills 扩展已 Final；
MCP Tasks 扩展是 2026-07-28 的长任务标准。本仓已有 `SKILL.md` 和 MCP 无状态核心，
补这两块是**采用面性价比最高**的工作。

**做什么**：
- **Agent Skills 规范补全**：frontmatter `license/compatibility/metadata/allowed-tools`；
  `scripts/`、`references/`、`assets/` 的渐进披露；`.agents/skills` 已由 `OMNI_AGENTS_SKILLS=1`
  门控支持（默认不开，避免把 coding-style 误注入运行时），本轮补的是 spec 字段与资源面，不是发现路径；
  `allowed-tools` 只作为**建议**，必须经策略审批，不能自动授权。
- **MCP Skills**：按扩展规范暴露 `skills/list` / `skills/get` / `resources/read`（方法名以 ext-skills 为准）；
  客户端发现/加载；能力声明诚实（未启用不广告）。
- **MCP Tasks**：`resultType:'task'` + `tasks/get` / `tasks/update` / `tasks/cancel`；
  持久化 task store；映射到 `run_workflow` / `run_goal` / `subagent`；TTL/状态/通知；
  仅当启用时广告扩展。

**落点**：`kernel/skill/` + `protocols/mcp/` + `config` 门控 + `tests/contract/`。
**判据**：Agent Skills 规范 fixture 兼容；路径穿越/签名/大小上限；MCP Skills 往返；
Tasks 生命周期（working→input_required→completed/failed/cancelled）+ 崩溃续跑 + 能力诚实。
**工作量**：25–30 h。
**风险**：扩展仍在演进 → 用 capability 门控 + 版本字段；不要让 `allowed-tools` 绕过审批。

### 5.6 P2：记忆治理 + 可靠性回执（候选 M37）

**为什么现在**：OWASP ASI06 把「记忆/上下文投毒」列为独立风险；本仓记忆是跨会话持久的，
一次投毒会反复召回。另一方面，本仓已有 pass@k/pass^k/长任务/注入度量，但买家拿到审计包时看不到
「这次运行有多可靠」。

**做什么**：
- **记忆治理**：每条事实加 `provenance { sessionId, eventIds, contentHash, sourceTrust }`；
  写入期准入（注入扫描、重复/矛盾检测、重要度阈值）；删除用墓碑（保留哈希、去除内容）；
  召回时对 `untrusted` 事实隔离/降权；审计包加 `memory_diff`；LongMemEval 回归门禁。
- **可靠性回执**：`ReliabilityReport = { passAtK, passAllK, tokensPerSolved, failureTaxonomy,
  injectionRecall, memoryRecall, sampleSize }`；签名后作为审计包的可选 `evaluation` 段；
  `verifyBundle` 可复核；无样本时明确写 `insufficient_sample`，不伪造。

**落点**：`kernel/adapters/memory/` + `kernel/eval/` + `receipts/auditBundle` 可选段 + `src/eval.ts`。
**判据**：投毒语料拦截率；逐条哈希篡改检出；墓碑后不可召回但链可验；LongMemEval 不回归；
可靠性报告可复算/签名/复核。
**工作量**：20–30 h。
**风险**：记忆治理容易过度设计 → 先做「来源哈希 + 写入准入 + 墓碑」三件，别做自动事实修正。

### 5.7 快速项（每项 < 1 天，先做不亏）

| 项 | 改动 | 价值 |
| --- | --- | --- |
| Agent Skills spec 字段 | `SkillMdCodec` 补 `license/compatibility/metadata/allowed-tools` + 序列化 + fixture；`.agents` 发现已存在（opt-in） | 兼容生态且不新增发现面 |
| `RunManifest.policySnapshotHash` | 对审批/RBAC/沙箱/暴露/意图策略做 JCS 哈希 | AAT 的前置；零行为变更 |
| `capabilities().securityPosture` | 如实报告注入/污点/意图/沙箱/审批哪些开、哪些关 | 买家一眼看到「默认安全姿势」，避免误读 |
| `docs/STANDARDS.md` | AAT/WIMSE/SCITT/MCP 扩展的观察清单 + 版本锚 | 防止把草案当标准写死；给后续里程碑依据 |
| ROADMAP 补账 | M30/M31 状态行 + alpha.10–16 发布记录 | 兑现「唯一规划源」纪律 |

---

## 6. 推荐路线

### 6.1 两条路线，先选目标

| 目标 | 优先顺序 | 理由 |
| --- | --- | --- |
| **D90 外部验证**（当前北极星仍是 0 反馈） | 发布 npm → Agent Skills + MCP Skills → 一条命令 demo/离线 viewer → AAT | 没有外部消费者，再深的证明也只是自证；Skills/MCP 是最低成本的「被使用」入口 |
| **差异化护城河** | AAT → CTA → 委托链 / 效果日志 → 记忆治理 | 这四层都直接复用现有密码学资产，且竞品短期难补 |
| **推荐（双轨）** | 一个季度：**M32 AAT** + **M36 采用面**（Skills/MCP + 发布） | 一条深水区 + 一条采用面；避免连续四个深水区把 10 h/周预算耗光 |

### 6.2 如果只做一件事

做 **AAT 决策级审计**。理由：
- 它把本仓最强的「回执/Merkle/证书」从「动作日志」升级为「授权证据」，是护城河的自然延伸；
- 它直接回应监管/采购的 Art. 12 / 人类监督 / 可追溯问题；
- 它不需要新密码学、不需要新顶层符号、不需要外部服务；
- 它同时为 CTA 的 `step-up receipt`、委托链的 `delegation` 记录、效果日志的「单次授权」提供落点。

### 6.3 每个里程碑的完成定义（建议写进 ROADMAP 判据）

1. **一个端口**：新能力先有 `contracts/ports/...`，实现只依赖端口；
2. **一个子路径**：不占顶层 60；`exports` 显式闭包 + `api:check` / `wiring:check` 绿；
3. **一套判据**：正常路径 + 篡改/重放/过期/越权矩阵 + 至少一条属性测试；
4. **一条诚实边界**：写清「不证明什么」（例如 AAT 不证明模型输出为真；CTA 不证明数据本身可信）；
5. **一次账实**：`plan:check` 条目 + `CHANGELOG` + `docs/` 同 commit。

### 6.4 明确不做（本轮到下一轮）

| 不做 | 原因 / 触发条件 |
| --- | --- |
| 一次实现完整 AAT -09 | tombstone / PQ 签名 / 硬件证明 / 闭源模型决策可复现都不是当前瓶颈；先做决策与导出子集 |
| 自建公共透明日志 / witness 网络 | 需要外部运维与信任根；留 `AuditAnchorPort`，宿主接 SCITT/Rekor |
| MicroVM / 远程沙箱 | 部署形状，属宿主；保持 `SandboxPort` 可插拔即可 |
| 完整 CaMeL / dual-LLM / 全量 IFC | 研究风险高；CTA 是可执行的最小闭环，先证明误报/收益 |
| 重新引入 A2A | 2026-11-04 已裁决移除；除非出现真实跨厂商消费者，否则只做协议观察 |
| MCP Apps / Agent 支付（AP2/x402） | 应用层/商业层，不是内核能力 |
| 为「看起来先进」加新顶层符号 | 60 位是硬约束；先回答「谁会用」 |

---

## 7. 参考来源

**项目内**
- [README](../README.md) · [ROADMAP](ROADMAP.md) · [ARCHITECTURE](ARCHITECTURE.md) · [BOUNDARY](BOUNDARY.md)
- [RECEIPTS](RECEIPTS.md) · [MATH](MATH.md) · [RESEARCH-2026-11](RESEARCH-2026-11.md) · [RESEARCH-2026-11B](RESEARCH-2026-11B.md)

**行业/社会**
- McKinsey, *State of AI 2026*（2026-11-01 摘要）：[McKinsey Greater China](https://www.mckinsey.com.cn/44%e7%9a%84%e4%bc%81%e4%b8%9a%e5%b7%b2%e5%ae%9e%e7%8e%b0ai%e5%85%a8%e4%bc%81%e4%b8%9a%e9%83%a8%e7%bd%b2%ef%bc%8c%e4%bd%a0%e7%9a%84%e7%bb%84%e7%bb%87%e5%9c%a8%e5%93%aa%e4%b8%80%e6%a1%a3%ef%bc%9f/)
- Optro, *Authority without oversight: The 2026 agentic enterprise report*（2026-10-08）：[Optro](https://optro.ai/blog/one-in-three-organizations-say-they-have-acted-on-wrong-decisions-made-by-ai-agents-optro-research-finds)
- Gartner, *Over 40% of Agentic AI Projects Will Be Canceled by End of 2027*（2025-06-25）：[Gartner](https://www.gartner.com/en/newsroom/press-releases/2025-06-25-gartner-predicts-over-40-percent-of-agentic-ai-projects-will-be-canceled-by-end-of-2027)
- J. Locke, *Gartner Says 40% of Agentic AI Projects Will Fail. Nobody Can Show the Math.*（2026-07-13）：[Zenodo](https://zenodo.org/records/21482266)
- 欧盟 AI Act 时间线调整（Omnibus VII，2026-06-22）：[贸法通](https://www.ctils.com/articles/26654)

**标准/协议**
- [Agent Audit Trail -09](https://datatracker.ietf.org/doc/html/draft-sharif-agent-audit-trail-09)（2026-10-26）
- [Rule Provenance -00](https://datatracker.ietf.org/doc/html/draft-piehl-agent-rule-provenance-00)（2026-10-11）
- [WIMSE 文档列表](https://datatracker.ietf.org/wg/wimse/documents/)（2026-11）
- [Verifiable Attenuated Delegation -03](https://datatracker.ietf.org/doc/html/draft-asor-wimse-agent-delegation-chain-03)（2026-10-27）
- [Context Taint Isolation -00](https://datatracker.ietf.org/doc/html/draft-durga-wimse-ctx-isolation-00)（2026-10-29）
- [Authorization-Evidence Records -01](https://datatracker.ietf.org/doc/draft-munoz-wimse-authorization-evidence/)（2026-07-19）
- [GILDA Agent Audit Record](https://datatracker.ietf.org/doc/draft-gilda-wimse-agent-audit-record/)
- [SCITT Architecture (RFC 9943)](https://www.rfc-editor.org/rfc/rfc9943.html)（2026-04）
- [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/)
- [MCP 2026-07-28 changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog) · [Tasks](https://modelcontextprotocol.io/extensions/tasks/overview) · [Skills](https://modelcontextprotocol.io/extensions/skills/overview) · [Auth](https://modelcontextprotocol.io/extensions/auth/overview)
- [Agent Skills specification](https://agentskills.io/specification) · [A2A v1.0](https://a2a-protocol.org/latest/specification/)

**GitHub（星标为 2026-11-09 快照）**
- [open-multi-agent/open-multi-agent](https://github.com/open-multi-agent/open-multi-agent) · [ifixai-ai/iFixAi](https://github.com/ifixai-ai/iFixAi) · [microsoft/agent-governance-toolkit](https://github.com/microsoft/agent-governance-toolkit)
- [bytedance/deer-flow](https://github.com/bytedance/deer-flow) · [ruvnet/ruflo](https://github.com/ruvnet/ruflo) · [affaan-m/ECC](https://github.com/affaan-m/ECC)
- [mattpocock/skills](https://github.com/mattpocock/skills) · [obra/superpowers](https://github.com/obra/superpowers) · [anthropics/skills](https://github.com/anthropics/skills)
- [conductor-oss/conductor](https://github.com/conductor-oss/conductor) · [triggerdotdev/trigger.dev](https://github.com/triggerdotdev/trigger.dev) · [hatchet-dev/hatchet](https://github.com/hatchet-dev/hatchet) · [julep-ai/julep](https://github.com/julep-ai/julep)
- [mem0ai/mem0](https://github.com/mem0ai/mem0) · [volcengine/OpenViking](https://github.com/volcengine/OpenViking) · [DeusData/codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) · [mksglu/context-mode](https://github.com/mksglu/context-mode) · [topoteretes/cognee](https://github.com/topoteretes/cognee)
- [trycua/cua](https://github.com/trycua/cua) · [wasmerio/wasmer](https://github.com/wasmerio/wasmer)

---

## 8. 附录：字段映射（实现时用）

### 8.1 内核事件 → AAT

| 内核事件 | AAT `action_type` | `record_phase` | 关键字段 |
| --- | --- | --- | --- |
| `session_meta` | `lifecycle` | pre | `agent_id`, `principal`, `config_hash`, `enabled_tools` |
| `decision`（新增） | `decision` | pre | `decision_type`, `policy_ref`, `request_digest`, `snapshot_hash`, `outcome` |
| `approval` 请求/回答（新增） | `escalation` | pre | `approval_request_id`, `by`, `at`, `expires_at`, `human_override?` |
| `tool_call` | `tool_call` | pre | `tool_name`, `parameters_hash`, `authorization_record_id` |
| `tool_result` | `tool_response` | post | `response_hash`, `parent_call_id`, `latency_ms` |
| `subagent` / 工作流委派（新增） | `delegation` | pre | `child_agent_id`, `authority`, `parent_record_id` |
| `system` 错误 / 工具失败 | `error` | post | `error_code`, `message_hash` |
| `heartbeat`（新增） | `lifecycle` | concurrent | `heartbeat` |
| `tombstone`（新增） | `lifecycle` | post | `tombstone`, `reason`, `record_hash` |
| 会话结束 | `lifecycle` | post | `session_hash`, `record_count`, `duration_ms` |

### 8.2 CTA 字段 → 内核来源

| CTA 字段 | 内核来源 |
| --- | --- |
| `parent_trace_ref` | `log.withTrace` 的 traceId / 回执链尾 |
| `system_prompt_digest` | JCS(system 消息) 的 SHA-256 |
| `data_plane_merkle_root` | 当前上下文数据块的有序 Merkle（域分离叶子） |
| `taint_lattice_level` | `ContextTaint`（由 `ToolOutputTrust` 映射，单调） |
| `tool_effect_class` | `ToolIntentPolicy.classify()` → `READ_ONLY/STATE_MUTATING/PRIVILEGED_ACTUATE` |
| `step_up_receipt_hash` | `ApprovalReceipt` / `StepUpReceipt` 的 JCS SHA-256 |
| `iat` / `exp` | 时钟 + 短 TTL（草案示例 60 s；时钟容差按草案 60 s 处理） |
| `signature` | `AgentIdentityPort.sign(JCS(payload))`（Ed25519） |

### 8.3 一句话边界

- AAT 证明「记录在动作之前存在、链未被改、授权只被用一次」；**不证明**模型输出为真、不证明
  签发方没有整体重写历史（无外部 witness 时）。
- CTA 证明「这次工具调用由某级污点上下文诱发、且有匹配的 step-up 回执」；**不证明**数据本身可信、
  不证明模型没有被欺骗。
- 委托链证明「子权限 ⊆ 父权限、主体不变、未过期」；**不证明**主体仍然在职/授权仍然有效
  （需要撤销/在线检查，超出离线链）。
- 效果日志证明「我们知道副作用是否发生过」；**不承诺**外部系统「恰好一次」（除非对端支持幂等键）。

---

> **下一步**：如果认可「AAT 决策级审计」优先级，建议先做 §5.7 的
> `policySnapshotHash` + `securityPosture` 两个快速项，再按 §5.1 的三项拆成三个 commit；
> 每个 commit 带判据与 `plan:check` 条目。本文不直接改 ROADMAP——候选编号（M32/M33/…）
> 需先补齐 M30/M31 的账实，再由用户裁决。
