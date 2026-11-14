# 标准观察清单（Agent 身份 / 审计 / 协议）

> **用途**：把「外部标准」与「本仓已实现/未实现」分开记账，避免把草案当最终标准写死。
> **纪律**：IETF Internet-Draft 未获 IETF 背书，随时可能改；引用时必须带版本与日期。
> **残余项**：「未实现/规划中」的外部标准项已统一登记 [RESIDUAL.md](RESIDUAL.md) §3；
> 本表只描述**标准对照**，不再作为待办来源。
> 最后复核：**2026-11-09**。

## 1. 审计 / 授权证据

| 文档 | 版本/日期 | 与本仓关系 | 状态 |
| --- | --- | --- | --- |
| Agent Audit Trail (AAT) | `draft-sharif-agent-audit-trail-09` / 2026-10-26 | `audit` 事件 + `AatExporter` 子集；见 [AAT.md](AAT.md) | **子集实现**（record phase / decision / principal / chain / session hash） |
| Rule Provenance | `draft-piehl-agent-rule-provenance-00` / 2026-10-11 | `PolicySnapshot` + decision/approval 分离；规则版本/策略快照哈希 | **部分**（无独立 recorder / 规则版本历史） |
| GILDA Agent Audit Record | `draft-gilda-wimse-agent-audit-record` | 授权决策审计记录 | 观察 |
| Authorization-Evidence Records | `draft-munoz-wimse-authorization-evidence-01` / 2026-07-19 | 签名授权证据 | 观察 |
| SCITT Architecture | RFC 9943 / 2026-04 | 外部透明服务/回执锚定 | **未实现**（留 `AnchorPort` 集成点；现有 RFC 3161 锚定） |

## 2. 身份 / 委托

| 文档 | 版本/日期 | 与本仓关系 | 状态 |
| --- | --- | --- | --- |
| WIMSE AIMS | `draft-ietf-wimse-aims-01` / 2026-11-02 | Agent 身份管理（WG 文档） | 观察 |
| Verifiable Attenuated Delegation | `draft-asor-wimse-agent-delegation-chain-03` / 2026-10-27 | 可衰减委托链（`par_hash`、主体不变、离线验证） | **未实现**（规划中） |
| Context Taint Isolation | `draft-durga-wimse-ctx-isolation-00` / 2026-10-29 | CTA 信封 / 污点格 / step-up 回执 | **子集实现**（污点格 / 数据面 Merkle / 执行前拦截 / MCP 服务端 `_meta` 校验；见 [CTA.md](CTA.md)） |
| WIMSE Workload Identifier | `draft-ietf-wimse-identifier-04` / 2026-10-23 | workload id 形状 | 观察 |

## 3. 协议 / 工具生态

| 标准 | 版本 | 与本仓关系 | 状态 |
| --- | --- | --- | --- |
| MCP | 2026-07-28 | 无状态 / `server/discover` / MRTR / `subscriptions/listen` | **已实现核心** |
| MCP Tasks | `io.modelcontextprotocol/tasks` extension | 长任务 `tasks/get` / `tasks/update` / `tasks/cancel` | **子集实现**（协议形状 + `McpTaskPort`；持久化/恢复由宿主） |
| MCP Skills | `io.modelcontextprotocol/skills`（SEP-2640 Final） | `SKILL.md` 发现/读取 | **子集实现**（`skills/list` + `skills/get` + 能力声明；客户端 `McpStatelessClient.listSkills/getSkill`；`scripts/references/assets` 渐进披露未做） |
| MCP Authorization | OAuth Client Credentials / Enterprise-Managed | MCP 客户端 bearer/oauth | **部分** |
| Agent Skills | `agentskills.io/specification` | `SKILL.md` + scripts/references/assets + 渐进披露 | **部分**（name/description/tags/resources/exclusive/license/compatibility/metadata/allowed-tools 已实现；scripts/references/assets 渐进披露与 MCP Skills 未实现） |
| A2A | v1.0 | Agent Card 签名 / 幂等 / 多租户 | **已移除**（2026-11-04 裁决；观察） |

## 4. 监管映射（只作能力对照，不作法律意见）

| 要求 | 本仓可提供的证据 | 缺口 |
| --- | --- | --- |
| EU AI Act Art. 12 自动日志 | 事件流 append-only、回执链、执行证书、AAT 导出 | 记录内容/格式的最终合规性需组织确认 |
| EU AI Act Art. 14 人类监督 | 审批端口、`ask_user`、决策/审批记录 | 审批 UI 反社会工程、审批疲劳度量 |
| ISO/IEC 42001 记录控制 | 审计包 / 选择披露 / 交付编码 | 组织级流程不在内核 |
| OWASP Agentic Top 10 (2026) | 对照结论沉淀于 ROADMAP §3 已完成里程碑（M33/M40/M52/M59 等） | ASI03/06/07 仍弱 |

## 5. 复核触发条件

出现下列任一情况时，重跑本清单并更新状态：

1. AAT / WIMSE 草案出新版本或进入 WG Last Call；
2. MCP 新 revision 或 Tasks/Skills 扩展脱离 Final；
3. 本仓新增/删除 `audit` 事件、委托链、CTA、MCP 扩展实现；
4. 发布 alpha 前（`npm run verify` 同批）。
