# AttestKernel 前沿技术调研（2026-12）：差距、薄弱点与最优提升方案

> 调研日期：2026-12-15
> 基线提交：`c6f9b8db`（已推送 origin/master），包版本 `@attestkern/kernel@0.1.0-alpha.65`
> 与本文前身的关系：`history/RESEARCH-2026-12-15.md` 以升级前 `9d62363f` 为基线，覆盖全仓 CR 与当时 GitHub 生态；本文以**升级后现状**重新对齐 2026-12 最新一手资料，只写增量结论，不重复旧账。
> 目标：找出当前真实薄弱点，对照前沿方案，给出符合四层内核边界、可验收、可退出的提升路线。

## 0. 结论摘要

升级后的 AttestKernel 在「工程纪律 + fail-closed + 可审计 + 模型中立 + 可嵌入」这条护城河上已经领先多数同类项目；60 顶层符号 / 18 子路径 / 0 环 / 0 跨层违规 / 1034 测试文件全绿的工程基线非常扎实。但对照 2026-12 的前沿，它仍有四个**实质性代差**，且这些代差都集中在「证据强度」而非「功能数量」：

| # | 代差 | 现状 | 前沿（2026-12） | 判断 |
| - | ---- | ---- | --------------- | ---- |
| 1 | 外部不可抵赖 | `AnchorPort` 仅 RFC3161/OTS 时间戳（证明"何时存在"）；`WitnessPort` 是 HMAC 抽象端口，签名密钥仍在宿主手里 | SCITT 已成 RFC 9943/9942/9995；Rekor v2 + bundle v0.3 可离线验证；铁律是**签名主体必须在 agent 信任边界之外** | 当前只能证明"内部一致 + 某时刻存在"，**无法证明唯一历史**——这是可信度上限 |
| 2 | 评测统计强度 | 40 任务 / k=1 / 单模型点估计；已补 `BinomialIntervalEstimator` 与 48 条红队语料，但无 pass@k/pass^k、无配对显著性、无 held-out、无发布门禁 | Inspect AI 出标准误差与 pass@k；τ-bench 给无偏估计；EvalShift 用配对 t/Wilcoxon + FDR + migration policy 门禁；SWE-bench Verified 已因过拟合被 OpenAI 弃用 | 自建区间估计只是起点，**决策级统计证据仍缺** |
| 3 | 门禁可证伪 | verify 18 项叶子全绿，但没有"删一个关键断言必须变红"的自检；404 个 `v8 ignore` 仍靠人工理由 | mutation / fault-injection / conformance 基线"过期即失败"成为主流门禁范式 | "绿"尚未被证明**能发现破坏** |
| 4 | 协议/策略互操作 | 自测覆盖 MCP/A2A/AG-UI/OTel，但无官方 conformance；策略只有内置 ToolGate/RuleApproval，无标准 PDP 端口 | MCP 官方 conformance（expected-failures 基线过期即失败）、A2A TCK（RFC2119 分级）、AuthZEN 1.0 Final 作为 PEP↔PDP 契约、Cedar/OPA Wasm 内嵌 | 可能"自洽但不互操作"，企业策略无法复用 |

**如果只投入三项**，建议顺序为：① 外部信任锚升级（DSSE/in-toto 信封 + Rekor v2 批量锚 + 边界外签名 + 缺失即拒绝）；② 评测 2.0（pass@k/pass^k + 配对显著性 + held-out + 发布门禁）；③ 门禁可证伪（mutation gate + conformance 基线）。这三项都**不需要绑定外部运行时**，可在内核侧以端口 + 离线验证器形式落地，符合"可嵌入"定位。

需要产品裁决或外部条件的方向（Windows MXC、Landlock TCP、Temporal/Restate、OPA/Cedar 默认策略、官方 SDK 矩阵）放在第 5 节 P2，建议保留端口、不默认绑定。

## 1. 调研方法与证据边界

- **现状核对**：直接读取当前 HEAD 的 `package.json`、新增契约与实现文件（`witnessPort.ts` / `witnessQuorumVerifier.ts` / `anchorPort.ts` / `receiptAnchor.ts` / `doctorReportBuilder.ts` / `binomialIntervalEstimator.ts`）、`defaults/convergence-budget.json`、18 个子路径与公开面；用 grep 验证能力"存在但弱"还是"完全缺失"。
- **外部检索**：以 2026-12 为时间锚，检索 durable execution、沙箱隔离、SCITT/Sigstore、评测框架、记忆系统、策略与协议六个方向的一手资料（官方 RFC / 官方博客 / 官方文档 / 论文 / GitHub 仓库），每条结论在第 8 节标注来源。
- **证据边界**：
  1. GitHub star 与厂商自报分数不是质量证明；Mem0/Zep 等记忆榜单在不同来源出现 93.4 / 94.4 / 73.8 等互斥数字，本文不以榜单作选型依据。
  2. 部分 2026 论文与博客为预印本/社区材料，结论仅作方向参考。
  3. Microsoft Execution Containers（MXC）的具体版本与日期来自二手科技媒体，落地前必须以 Microsoft 官方 SDK 文档复核。
  4. 本文是需求调研，不替代 spike、故障注入实测、真实环境 canary 与发布审批。

## 2. 升级后真实能力基线（本次核对结果）

| 维度 | 当前读数 | 来源 |
| ---- | -------- | ---- |
| 版本 / 公开面 | `0.1.0-alpha.65`；顶层 60 符号、18 curated 子路径 | `package.json`、`README.md` |
| 结构 | 四层单向依赖；运行时环 0、跨层违规 0；entry 16 / contracts 672 / kernel 1907 / protocols 220 文件 | `docs/ARCHITECTURE.md` 机检快照 |
| 预算棘轮 | `src.lines` 上限 194,959、`src.files` 2,814；每次上调均带 `--reason` | `defaults/convergence-budget.json` |
| 测试 | 1034 测试文件全绿（升级后），0 用例失败 | 上一轮验收记录 |
| 审计 | 分段轮转 + manifest + 跨段链锚 + 崩溃恢复；fail-closed 坏链 | `auditSegment*` / `auditLog.ts` |
| 信任锚 | `AnchorPort.anchor()` 返回 RFC3161/OTS 令牌，失败返回空数组；`ReceiptAnchor` 带 nonce 回验 | `anchorPort.ts` / `receiptAnchor.ts` |
| 见证 | `WitnessPort.attest()/verify()` + `HmacWitness` + `WitnessQuorumVerifier`（quorum + 三档 tier） | `src/contracts/ports/receipts/` / `src/kernel/receipts/witness/` |
| 能力/诊断 | `NetworkIsolationCapability`（hard-block/proxy-enforced/advisory/none）+ `DoctorReportBuilder`（7 项检查） | `networkIsolationCapability.ts` / `doctorReportBuilder.ts` |
| 评测/红队 | `BinomialIntervalEstimator`（bootstrap 95% CI）+ 48 条固定红队语料 + `redteam:check` | `src/eval.ts` / `scripts/redTeamCorpus.ts` |
| 发布 | 固定 Actions SHA、CodeQL + dependabot、SPDX SBOM + tarball digest、`release:attest` | `.github/` / `scripts/releaseAttestation.ts` |
| 记忆/检索 | 已有 BM25 索引、file/model reranker、`longMemEval`、`retrievalContextSupply` | `src/kernel/context/`、`src/kernel/eval/` |
| **确认缺失** | Rekor/SCITT/DSSE/in-toto 透明日志适配；OPA/Cedar/AuthZEN 策略端口；官方 conformance 套件；mutation / chaos 门禁；`pass@k`/`pass^k` 与配对显著性 | grep 无匹配、`package.json` scripts 无对应项 |

一个关键判断：当前项目**不是"没有"检索增强或评测基础**，而是**证据强度不够**。因此方案以"在已有端口上叠加标准证据格式与统计判据"为主，避免推倒重来。

## 3. 六条前沿主线与对项目启示

### 3.1 Durable execution：durability 是运行属性，不是 agent 代码属性

2026 年的主流结论已经收敛：把 agent 做成**无状态、可丢弃**，由 stateful kernel 持久化工作流状态；恢复单位各有不同——Temporal 用事件历史重放、DBOS 用 `(workflow_uuid, function_id)` 采纳已记录结果、Microsoft Agent Framework 用 superstep checkpoint、LangGraph 用 thread checkpoint；**没有任何一种机制单独让外部副作用 exactly-once**。两个关键细节：HITL 恢复与崩溃恢复外形相同但语义不同（前者注入新输入，后者必须从最后 checkpoint 无输入续跑）；代码变更期间的运行需要 Worker Versioning / 幂等键 / continue-as-new 等显式契约。项目已有 interrupt/resume/checkpoint/lease 与 automation 退避，方向正确；缺的是把"恢复语义、副作用边界、代码版本契约"显式化并与 attempt/idempotency 绑定。**启示**：保持自研内核 + 端口，不默认绑定 Temporal；但应把 recovery unit、effect ambiguity、version contract 写入公开语义与测试。

### 3.2 沙箱与网络隔离：边界正在上移到 OS 原语与 harness/compute 分离

- Anthropic 披露 Claude Code 从"逐项授权"转向 OS 沙箱（macOS Seatbelt / Linux bubblewrap）后，权限弹窗减少 84%，并明确"分类器、系统提示、模型训练无法提供绝对保证，真正决定访问边界的是运行环境"。 disputes 案例显示信任目录未确认前解析 `.claude/settings.json` hook 的风险。
- 四大云（AWS Firecracker microVM / GKE gVisor / Azure Hyper-V / Cloudflare microVM）+ Google Agent Sandbox 已把 gVisor + 默认拒绝网络作为出厂基线，配预热池（90% 分配 <200ms）。
- NVIDIA OpenShell（CNCF Sandbox）把权限校验移出推理循环：Landlock LSM 锁路径 + CONNECT 代理走 OPA 判定 + 凭证不进沙箱（占位符由监管层注入）。这与项目现有 `egressProxy` + `ShellChildEnv` 思路高度同构。
- **Landlock 事实澄清**：ABI v4 起支持 TCP **端口**级规则，ABI 9 是 UNIX socket resolve、ABI 12 是 namespace/capability 限制。因此"目的地级 egress 阻断"仍需 netns + proxy 或 gVisor，不能只靠 Landlock。
- Microsoft Execution Containers（MXC）在 Build 2026 / KB5120998 预览中提供 Windows 进程/会话隔离与策略驱动权限——**这是 Windows hard-block 的新选项**，但来源为二手媒体，需官方复核。
**启示**：项目的 `networkIsolation` 三档自述方向正确；下一步不是自建 gVisor，而是把 canary 做成真实子进程探针（含不遵守代理变量的原生 socket），并对 Windows 预留 MXC/AppContainer 适配端口。

### 3.3 外部不可抵赖：2026 年标准已经落地，且铁律是"签名主体在边界外"

这是本项目**最大且最可落地的代差**。关键事实：

- **SCITT 体系已从草案成为正式标准**：RFC 9943（架构，2026-06）、RFC 9942（COSE Receipts + RFC9162_SHA256 Merkle + inclusion/consistency proof，2026-06）、RFC 9995（COSE Hash Envelope，只签摘要，2026-07，适合敏感回执）、RFC 9864（COSE Ed25519 = -19）。仅 HTTP API（SCRAPI）仍是 draft。
- **Sigstore**：Rekor v2（rekor-tiles）2025-10 GA，基于 Tessera，只保留 `hashedrekord`/`dsse` 两类 entry，**不再签发 SET**，时间改由 RFC 3161 TSA 提供；v2.4.9 于 2026-12-04 发布。cosign v3 + bundle v0.3 把证书、签名、inclusion proof、时间戳打进一个 `.sigstore.json`，可离线验证。分片 URL 会轮换，信任根走 TUF，不能硬编码。
- **签名主体**：成熟模式是 MCP 网关 / 工具提供方 / daemon 在 agent 信任边界外签名，agent 拿不到密钥；agent 自签只能证明"有个持钥进程说了这句话"。
- **信封收敛交集**：`in-toto Statement v1` + `DSSE` + `Ed25519（JCS 规范化）` + `SHA-256 哈希链` + `Rekor/SCITT inclusion proof` + `RFC 3161 时间戳`。in-toto 社区已有 agent decision receipt predicate 提案（PR #549，尚未进官方命名空间）。
- **witness quorum 数学**：容忍 f 个不诚实见证需 `2k − n > f`；常见 5-of-7 容忍 2 作恶 + 2 离线；需一个 "mirror 必须在每个 quorum" 约束；见证只保证**不一致可检测**，不保证完整（日志可省略条目）。
- **两个常被忽略的失败模式**：截尾（tail truncation）——哈希链发现不了末端被删，需外部锚点或 committed count 对账；合谋重写——持钥方能改写链并重新锚定，离线验证器只看一个版本。
- **准入铁律**：把 anchor 缺失设为 fail-closed（`missing anchor → deny`）；签发身份与 issuer 必须显式绑定并钉死到 repo/workflow/ref。
**启示**：项目现有 `AnchorPort` 只证明"某时刻存在"，`WitnessPort` 的 HMAC 密钥仍在宿主手里，等价于自签自证。最小升级不需要联网即可起步：先做"边界外签名 + JCS + 哈希链 + 离线验证 CLI"，再批量锚 Rekor v2（把 Rekor 从写路径移开），最后上 witness 阈值。这与 `ReceiptTrustTier` 三档（`self-consistent` / `anchored` / `witnessed`）天然对齐——只需把档位判据换成标准证据。

### 3.4 评测：从"一次通过率"到"可发布的决策证据"

- Inspect AI（UK AISI / Meridian Labs）对每样本沙箱化，结果带**标准误差**，重复 epoch 可归约成 pass@k；Pydantic Evals 提供不调用模型的 typed 工具调用检查（ToolCorrectness / TrajectoryMatch / ArgumentCorrectness / 预算约束）；promptfoo 以 YAML 配置做红队与 CI 门禁（MIT，被 OpenAI 收购后仍开源）。
- 统计量：τ-bench 无偏估计 `pass@k = 1 − C(n−c,k)/C(n,k)`、`pass^k = C(c,k)/C(n,k)`；前者适合"多次尝试至少一次成功"，后者适合"每次都要成功"的面向用户场景。单一 50% 成功率的任务，连续 5 次全成功只有 3.125%。
- EvalShift 的做法最接近"发布门禁"：对同一批录制轨迹跑当前与候选模型，逐例配对 t 检验 / Wilcoxon + effect size CI + FDR 校正 + migration policy（回归/成本/延迟预算）→ pass/conditional/fail/inconclusive，GitHub Action 仅在 fail 时挂 PR。
- 评测方法论：从真实 incident 建 10–20 类 failure taxonomy；golden dataset 50–200 例 git 版本化；scorer 组合约 60% 确定性 / 30% LLM judge / 10% 人工；LLM judge 必须做位置/长度/模型族压力测试并用冻结集校准。
- SWE-bench Verified 已被 OpenAI 停用（审计 138 道反复失败题，59.4% 存在测试或题面问题，训练数据覆盖）；公开榜单不能替代自有 golden set。
**启示**：已补的 `BinomialIntervalEstimator` 解决了"点估计无区间"，但还缺 pass^k、配对比较、按层分桶的 CI 门禁与 held-out 私有集。建议把评测结果作为版本门禁，而不是一次性报告。

### 3.5 记忆：增益来自四件事叠加，安全来自"写入闸门 + 检索时判定"

- 共识转向：记忆不再是"向量库 + RAG"，而是生命周期治理 + 受控写入 + 双时态事实。检索增益可叠加：Anthropic Contextual Retrieval 的 top-20 失败率 5.7% → 3.7%（contextual embedding）→ 2.9%（+contextual BM25）→ 1.9%（+reranker）；Mem0 v3 用 ADD-only 抽取 + 语义/BM25/实体三信号融合；Zep/Graphiti 用双时态四时间戳（`valid_at`/`invalid_at`/`created_at`/`expired_at`）+ set-valued provenance + 明确"无 LLM 在环重排"；LightMem（ICLR 2026）用睡眠期离线整合把在线 token 降 38×。
- 项目已有 BM25、file/model reranker、longMemEval 基础，缺的是**情境前缀化（contextual retrieval）、RRF 多信号融合、recency/trust 加权、轻量 cross-encoder**这几层。
- **安全侧更重要**：OWASP 2026 把记忆投毒列为 ASI06；MINJA 仅凭正常查询即可注入（报告注入率 98.2%、攻击成功率 76.8%）。已被证明失效的防线包括写时过滤器、内容自评、"来源字符串"。较稳的做法是：**检索时而非写时判定**、来源分级 + 信任加权（外部未验证来源不能以用户事实权重注入）、代码层写入闸门（模型只能提议）、agent 自身输出不回灌为可信记忆、未验证条目 quarantine/TTL、作用域隔离、把记忆当数据不当指令、版本化可回滚。
**启示**：这是"小改动高杠杆"的方向——记忆衰减与 trust 加权是**检索期变换，不需重索引**；但记忆投毒防御必须与已有 ToolGate 的用户/租户上下文联动，不能只靠文本过滤。

### 3.6 策略与协议：标准接口已经出现，自洽不等于互操作

- **策略**：OPA 官方范式是 harness = PEP、OPA = PDP，bundles 可热更新、decision logs 可审计；Cedar 默认拒绝 + forbid 优先，但有 **skip-on-error** 陷阱（读取不存在属性的 forbid 在错误时被跳过，保护失效），必须 `has` 检查并把错误诊断降级为拒绝。标准化的 PEP↔PDP 契约是 **OpenID AuthZEN Authorization API 1.0**（2026-01-12 Final）：`subject/action/resource/context` → `{decision, reasons}`。内嵌形态可选 Wasm（OPA WASM bundle 或 Cedar wasm32-wasi），用 fuel/epoch 限制；策略 bundle 必须签名 + pin SHA-256（防旧签名 bundle 重放）；不可覆盖的 floor（私有地址默认阻断等）必须由代码固定，策略只能收紧。
- **协议**：MCP 稳定版 2026-07-28（无状态核心、`server/discover`、MRTR、header routing、`ttlMs`/`cacheScope` 可缓存列表、Tasks 转扩展、RFC 9207 issuer 校验、CIMD 取代 DCR、`traceparent` 进 `_meta`），下一版 2027-03-30。官方 conformance 的关键机制是 **expected-failures 基线 + 过期即失败**（基线项若通过也返回退出码 1）。A2A v1.0.0/1.0.1，TCK 按 RFC2119 分级（MUST 失败即 NOT CONFORMANT，SKIP/NOT TESTED 不算通过），且明确有未覆盖区（任务内授权、TLS、卡片签名等）。AG-UI 1.0 于 2026-09-17 冻结，31 事件 / 8 家族，Schema 优先于正文，官方一致性语料测消费者侧。OTel GenAI 已迁出主仓库，独立仓库 v0.1.0（2026-11-21），所有 `gen_ai.*` 仍为 Development，`gen_ai.provider.name` 取代废弃的 `gen_ai.system`，内容默认不采集。
**启示**：项目已声明支持这些协议版本，但缺官方 conformance 证据；策略侧若要接企业 OPA/Cedar，应先定义符合 AuthZEN 的 `PolicyDecisionPort`，与内置 ToolGate 并存、以 floor 为准。

## 4. 差距矩阵（当前 → 前沿）

| 能力 | 当前 | 2026 前沿 | 差距性质 | 优先级 |
| ---- | ---- | --------- | -------- | ------ |
| 回执不可抵赖 | RFC3161/OTS 时间戳 + HMAC 抽象见证 | SCITT RFC + Rekor v2 bundle + 边界外签名 + witness quorum | **证据强度**：可证明存在，不可证明唯一历史 | P0 |
| 回执格式互操作 | 自研 JCS + SHA-256 链 | DSSE + in-toto Statement v1 + COSE/Ed25519 + bundle v0.3 | **格式**：无法进 cosign/in-toto 验证器 | P0 |
| 评测统计 | k=1 点估计 + bootstrap CI + 48 红队语料 | pass@k/pass^k + 配对显著性 + held-out + 发布门禁 | **决策强度**：无版本间"差异是否真实" | P0 |
| 门禁可证伪 | 18 项叶子全绿，无 mutation | 基线过期即失败 + 故障注入 + conformance | **可信度**：绿未被证明能发现破坏 | P0 |
| 协议一致性 | 自测 MCP/A2A/AG-UI/OTel | 官方 conformance / TCK / fixtures | **互操作**：可能自洽但不互操作 | P1 |
| 策略端口 | ToolGate / RuleApproval 内置 | AuthZEN 1.0 + OPA/Cedar Wasm + floor | **生态复用**：企业策略无法接入 | P1 |
| 记忆检索 | BM25 + reranker + LongMemEval | contextual retrieval + RRF + 时间/信任加权 + 投毒防御 | **质量 + 安全**：缺情境前缀与写入闸门 | P1 |
| 网络隔离 | 三档能力自述，代理变量 | OS 沙箱 + 真实 canary + gVisor/MXC | **强度**：声明与运行事实未对齐 | P2（外部条件） |
| Durable engine | interrupt/resume/checkpoint/lease | 两层引擎组合 + version contract + effect ledger | **语义显式化**：无需绑定外部引擎 | P2（裁决） |
| 可观测性 | JSONL/OTLP + GenAI 属性测试 | OTel GenAI v0.1.0 + Collector 端到端 | **字段漂移**：gen_ai.system 已废弃 | P1 |

## 5. 最优提升方案（按 ROI 与内核边界排序）

### P0-A：外部信任锚升级（最高价值，纯内核侧可起步）

**目标**：把 `anchored`/`witnessed` 两档从"有令牌"升级为"可离线验证的标准证据"。

**范围**
1. 新增 `ReceiptEnvelopePort` / `EvidenceBundle` 契约：DSSE 信封 + in-toto Statement v1（subject 用 digest，`predicateType` 指向项目自定义 action-receipt profile），Ed25519 + JCS 规范化，保持现有 60 顶层符号不变、走子路径导出。
2. 新增 `TransparencyAnchorPort`（与 `AnchorPort` 并存，不破坏现有 RFC3161 令牌）：批量把哈希链终态作为 `hashedrekord`/`dsse` entry 提交 Rekor v2 / SCITT TS，回写 inclusion proof + checkpoint + log index 到链内 `transparency.checkpoint` 事件；**批量锚定，Rekor 不在写路径**。
3. 离线 `EvidenceVerifier`：bundle v0.3 + TUF 信任根 + identity/issuer 显式绑定；验证顺序固定（时间 → 证书有效 → inclusion → entry body → 签名 → 身份）；**anchor 缺失即 fail-closed**（可配置 strict/balanced）。
4. 升级 `WitnessQuorumVerifier` 阈值语义：`2k − n > f` + mirror 约束 + committed count 对账（检测截尾）；明确"见证只保证不一致可检测，不保证完整"。
5. 签名主体外置选项：`ExternalSignerPort`，让宿主把签名密钥放在独立 daemon / 网关，agent 进程只提交事件帧。

**验收判据**
- 篡改 payload / 换签名 / 删行 / 插行 / 重排 / 换锚点 / 缺锚点 → 离线验证器逐项 fail-closed。
- 用真实 Rekor v2 只读条目跑一次 inclusion proof 解析（本地 stub 只能测格式）。
- 三档 verdict 与证据严格对应：无证据 = `self-consistent`，仅时间戳 = `anchored`，标准 bundle + quorum = `witnessed`。
- 批量锚定失败时 agent 主循环不阻塞；回执如实标记 anchor 缺失。

**工作量**：L（可分 3 个 spike：信封/验证器 → 透明日志适配 → quorum 与截尾）。

### P0-B：评测 2.0 与发布门禁

**目标**：把评测从"报告"变成"可阻断发布的决策证据"。

**范围**
1. 在 `src/eval.ts` 补 `passAtK` / `passPowK` 无偏估计（τ-bench 公式）与按层分桶；`BinomialIntervalEstimator` 保持，增加分层 bootstrap。
2. 配对比较器：同一 golden set 上当前/候选逐例配对，t 检验或 Wilcoxon + effect size CI + FDR 校正；输出 `pass/conditional/fail/inconclusive`。
3. 失败分类法（10–20 类，来自真实 incident）+ trajectory scoring（工具选择、参数正确性、顺序、预算）+ recovery 标签（安全重试 vs 重复副作用）。
4. held-out 私有集：不入库，只登记 digest + 结果；公开集与私有集分离，防过拟合。
5. 新增 `npm run eval:gate`：回归超阈值 / 关键层显著下降 / 失败分类缺失即阻断发布；接入 CI。

**验收判据**
- 给定固定样本，pass@k/pass^k 与手工计算一致；CI 中注入一次回归，门禁变红。
- 报告含模型、harness、k、预算、镜像、随机种子、点估计 + 95% CI、配对差异、成本与 p95 墙钟。
- 公开集与 held-out 集 digest 分离，私有集内容不在仓库。

**工作量**：M–L（统计为 M，golden set 与门禁接线为 L）。

### P0-C：门禁可证伪（mutation gate）

**目标**：证明"绿色"确实能发现破坏，而不是窄分母或偶然通过。

**范围**
1. 对四个不变量（append-only、tool_call/result 配对、压缩确定性、回执链线性）各做一组**变异算子**：翻转判断、删除一个断言、改成静默夹取。
2. `npm run mutation:gate`：在临时 worktree 自动应用变异 → 跑定向测试 → 必须有至少一项失败；未被杀死的变异列出并计入预算（只降不升）。
3. 覆盖率 exclusion 机器可读化：每个 `v8 ignore` 带分类（平台/不可注入 IO/防御不可达/夹具）与证据索引；无原因的 ignore 为 0。
4. 把 conformance 基线"过期即失败"范式引入项目自己的 golden：预期失败项若通过也判红，强制更新基线。

**验收判据**
- 四组变异全部被杀死；杀不掉的列入 explicit waiver 并带到期日。
- 删除任一核心不变量测试，`verify` 必红。
- 每个 ignore 可关联到测试、端口注入或平台矩阵。

**工作量**：M（四个不变量的定向变异约 1–2 人周量级）。

### P1-D：官方 conformance 互操作矩阵

**目标**：从"实现协议"升级为"可与官方生态互操作并可演进"。

**范围**：MCP 用 `@modelcontextprotocol/conformance`（pin 精确版本 + `--requirements 2026-07-28` + expected-failures 基线过期即失败 + 官方 Action），并自行审计不计分场景的 `checks.json`；A2A 用官方 `a2a-tck`（MUST 失败即失败，MANUAL/NOT TESTED 不算通过）；AG-UI vendor 官方 1.0 Schema + conformance stream 并做 SHA-256 drift；OTel 锁 `semantic-conventions-genai v0.1.0`，改用 `gen_ai.provider.name`，MCP `traceparent` 入 `_meta`（SEP-414），升级后看 trace 并做新旧字段 COALESCE（不求和）。

**验收判据**：每个发布版本跑一遍官方矩阵；协议升级出现行为差异即红；trace 缺字段/错字段/泄露字段变红。

**工作量**：M（工具接入为主，失败项修复另计）。

### P1-E：标准策略决策端口

**目标**：让企业在不改动内置 ToolGate 的前提下接入 OPA/Cedar。

**范围**：定义 `PolicyDecisionPort`，请求/响应对齐 AuthZEN 1.0（`subject/action/resource/context` → `decision + reasons + policyVersion/hash`）；扩展 `ask`/`rate-limit`/`redact` 仅用于不可逆动作；**策略评估出错一律拒绝或进审批**（显式区分"未匹配"与"评估出错"，避开 Cedar skip-on-error 坑）；不可覆盖 floor 由代码固定，策略只能收紧；提供 Wasm 内嵌形态（fuel/epoch + bundle 签名 + SHA-256 pin）与 `evaluate_only` shadow 模式。

**验收判据**：allow/deny 双套用例 + 属性缺失专项 + shadow 模式；同一输入下内置策略与外部策略差异可解释；floor 无法被策略放宽。

**工作量**：M（端口 + Cedar/OPA 适配器各一个 spike）。

### P1-F：记忆检索增强与投毒防御

**目标**：用检索期变换提高命中率，用代码闸门堵住 ASI06。

**范围**：在现有 BM25 + reranker 上叠加 contextual retrieval（写入时生成 50–100 token 情境前缀，供 embedding 与 BM25 共用）、RRF 多信号融合、recency/trust 加权（检索期，不重索引）；轻量 cross-encoder 作为可开关降级层；记忆写入闸门（模型只提议、代码决定；拒 agent 自身输出；外部来源 quarantine/TTL；按 user/tenant 强制分片；检索结果以"带来源与时间范围的数据块"注入，明确非指令）；记忆变更日志与异常信号监控。

**验收判据**：自建 50–200 题内部集做逐层消融（纯向量 → +BM25 → +情境 → +加权 → +reranker），报告 recall@k / nDCG / 注入 token / p50-p95；投毒语料（含 MINJA 式查询注入）能被隔离且不触发越权工具。

**工作量**：M（检索增强 S–M，安全闸门 M）。

### P2：需产品裁决或外部条件（保留端口，不默认绑定）

| 方向 | 建议 | 触发条件 |
| ---- | ---- | -------- |
| Windows 硬网络隔离 | 预留 `NetworkIsolationBackendPort`；spike 验证 MXC / AppContainer / WFP；用官方 SDK 复核后再定 | 有 Windows 沙箱 canary 通过证据 |
| Linux Landlock TCP / gVisor | Landlock 仅做端口级规则；目的地级用 netns + proxy 桥或 gVisor/Kata 适配端口，不自建沙箱 | 有真实 canary 证明原生 socket 无法绕过 |
| Durable engine | 保持自研内核 + 端口；把 recovery unit、effect ambiguity、version contract 写入语义；若接 Temporal/DBOS 只做外层业务阶段 | 有跨进程长任务与代码变更期运行的真实需求 |
| 多模型 k≥5 评测预算 | 日常单模型冒烟、发布前多模型；held-out 私有集不入库 | 模型评测凭据与预算获批 |
| 默认 witness 策略 | strict profile 默认要求外部 anchor，balanced 允许显式降级 | P0-A 完成后 |

## 6. 明确不做（与旧 CR 一致，并补充新理由）

| 不做 | 理由 |
| ---- | ---- |
| 默认绑定外部 durable engine / 云沙箱 | 破坏可嵌入定位；只保留端口与适配器 |
| 把 LLM judge 当唯一裁决或唯一安全门 | 不确定、可注入、不可稳定复现 |
| IETF 个人草案当合规依据 | agent 回执近 50 个个人草案竞争，SCITT 尚未出 agent profile；只作格式参考 |
| 把记忆 provenance 当真伪证明 | provenance 证明来源不证明内容安全（MINJA 可注入带合法来源的记录） |
| 用更多公开 fixture 刷分 | 过拟合；SWE-bench Verified 已因此被弃用 |
| 用更宽 coverage exclusion 换绿门 | 直接破坏安全证据；必须逐文件、逐原因登记 |
| 自建 Cedar/OPA 策略语言 | 复用标准引擎，内核只定义端口与 floor |

## 7. 建议推进顺序与退出条件

1. **第 1 阶段（P0-A 第一步 + P0-C）**：DSSE/in-toto 信封 + 离线验证 CLI + mutation gate。退出条件：篡改/缺锚逐项 fail-closed，四个不变量变异全被杀死。
2. **第 2 阶段（P0-A 第二/三步 + P0-B）**：Rekor v2 批量锚 + witness 阈值；评测 pass@k/pass^k + 配对门禁。退出条件：真实 Rekor 条目可离线验证；注入回归时 `eval:gate` 变红。
3. **第 3 阶段（P1-D/E/F）**：官方 conformance、AuthZEN 策略端口、记忆检索与投毒防御。
4. **持续**：P2 在触发条件满足后以 spike 立项；任何 spike 两周内拿不到可复现指标就停止，不进主线。

## 8. 参考来源

**规范与官方**
- [RFC 9943 SCITT Architecture（2026-06，Proposed Standard）](https://www.ietf.org/rfc/rfc9943.html)
- [RFC 9942 COSE Receipts / RFC 9943 架构草案历史](https://datatracker.ietf.org/doc/draft-ietf-scitt-architecture/8/)
- [SCITT receipts 说明（RFC 9942/9943/9995/9864 对照）](https://whisper.online/docs/scitt-receipts)
- [agent-custody 对齐 SCITT（RFC 对照与 agent profile 讨论）](https://github.com/svayatta/agent-custody/raw/refs/heads/main/packages/receipts/docs/scitt.md)
- [Rekor v2 / rekor-tiles（GA 2025-10，v2.4.9 2026-12-04）](https://shadowgraph.io/sigstore/rekor-tiles)
- [Keyless Signing / Rekor v2 / cosign v3 与 bundle 验证](https://bex.co/blog/2026/09/22/sigstore-keyless-rekor-v2-cosign-v3-admission)
- [Sigstore Bundle Verifier（bundle v0.3 离线验证顺序）](https://ecdsa.com/tools/sigstore-bundle-verifier)
- [MCP 2026-07-28 规范发布说明](https://blog.modelcontextprotocol.io/posts/2026-07-28/)
- [MCP 2026-07-28 changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
- [MCP conformance 在 SDK 仓库的集成（expected-failures 基线）](https://github.com/pugsatoshi/conformance/blob/main/SDK_INTEGRATION.md)
- [A2A 协议 FAQ（v1.0.0 / v1.0.1、TCK、Inspector）](https://a2acn.com/docs/faq/)
- [Anthropic Contextual Retrieval（失败率 5.7→1.9%）](https://www.anthropic.com/research/contextual-retrieval)
- [Zep Facts 双时态四时间戳](https://help.getzep.com/v3/facts.md)
- [Zep provenance 建模](https://www.getzep.com/blog/how-zep-tracks-provenance-in-agent-memory/)
- [OWASP ASI06:2026 Memory & Context Poisoning](https://www.softwaresecurity.com/owasp-agentic-top-10/2026/asi06)
- [AI Memory Security Best Practices（零信任记忆）](https://evermind.ai/blogs/ai-memory-security-best-practices)

**论文与调研**
- [Durable execution for AI agents 2026（六方案对照）](https://cadenya.com/other-content/durable-execution-for-ai-agents)
- [State persistence strategies for long-running AI agents（stateless worker + durable kernel）](https://tryinterlock.com/blog/state_persistence_strategies_for_long_running_ai_agents.php)
- [Recovery Semantics Across Agentic Runtimes（Temporal/DBOS/MAF/LangGraph）](https://hyper.media/hm/z6Mkpb42xebXipqcSxAbfta5ADFyU99FF9NdCQcAcrfKtT1z/research/agentic-systems/recovery-semantics-comparison)
- [Agent 长任务中断恢复原则（GitHub 中文整理）](https://github.com/runzhliu/aik8s/blob/main/translations/en/ai-k8s/rag-agent/agent-long-running-durable-execution.md)
- [LightMem: Lightweight and Efficient Memory-Augmented Generation（ICLR 2026）](https://arxiv.org/pdf/2510.18866.pdf)
- [Mem0 v3 迁移说明（ADD-only + 多信号检索）](https://docs.mem0.ai/open-source/graph%5Fmemory/overview)
- [Agent 评测：pass@k/pass^k 与轨迹评估](https://aimap.page/zh-hans/learn/agents/agent-evaluation)
- [Best open-source LLM evaluation frameworks 2026](https://www.evalshift.dev/blog/open-source-llm-evaluation-frameworks)
- [Best AI agent evaluation tools 2026（Inspect/Pydantic/Opik/EvalShift）](https://www.evalshift.dev/blog/best-ai-agent-evaluation-tools)
- [Custom eval design：incidents → CI gates](https://www.digitalapplied.com/blog/ai-agent-eval-frameworks-testing-guide-2026)
- [Anthropic 安全隔离架构（Seatbelt/bubblewrap，弹窗降 84%）](https://news.qq.com/rain/a/20260807A0BABV00)
- [Google Agent Sandbox / Substrate（gVisor + 预热池）](https://new.qq.com/rain/a/20260730A07NN000)
- [NVIDIA OpenShell（Landlock + CONNECT 代理 + OPA）](https://news.sohu.com/a/1109474704_122036485)
- [AWS/Azure/GCP/Cloudflare 智能体沙箱架构对比](https://news.qq.com/rain/a/20260728A0044C00)

**本仓证据**
- `package.json`、`README.md`、`docs/ARCHITECTURE.md`、`defaults/convergence-budget.json`
- `src/contracts/ports/receipts/{anchorPort,witnessPort,witnessAttestation,witnessVerdict,receiptTrustTier}.ts`
- `src/contracts/ports/receipts/actionReceipt/receiptAnchor.ts`
- `src/kernel/receipts/witness/{hmacWitness,witnessQuorumVerifier}.ts`
- `src/kernel/composition/doctorReportBuilder.ts`、`src/kernel/eval/statistics/binomialIntervalEstimator.ts`
- `scripts/redTeamCorpus.ts`、`scripts/releaseAttestation.ts`
- `history/RESEARCH-2026-12-15.md`（升级前基线 CR）

## 9. 证据边界与复核建议

- 厂商自报的记忆与评测分数互斥性大，所有选型必须用自己的 50–200 题 golden set 复现。
- MXC 具体版本/日期为二手来源，Windows 方向立项前先查 Microsoft 官方 SDK 文档。
- 本文未做故障注入实测，也未连接真实 Rekor/TSA；P0-A 的可行性需在 spike 中用真实只读条目验证。
- `gen_ai.*` 全部仍是 Development，OTel 独立仓库尚未发 schema URL；不要把它当稳定数据库契约。
- IETF agent 回执个人草案不构成标准；`draft-farley-acta-signed-receipts`、`draft-sahu-agent-action-receipts` 等仅作格式参考。
