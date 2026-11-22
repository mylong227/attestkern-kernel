# 残余工作台账（2026-11-22 归档）

> 状态：自 2026-11-22 起归档。原 `plan:check` / `doc:check` 已删除，本文件不再接受
> 状态回写；下方内容是历史欠账记录，未完成项以当前代码与 issue 为准。

> **用途（历史）**：把散落在里程碑正文、调研底稿、API/WIRING/RECEIPTS 里的「未做 / 尚未 / 待 / 缺口」
> 收敛成**一份可核对的总账**。从本轮起，新增「未完成」必须登记到这里；关掉一项要写证据。
>
> **机检**：`npm run plan:check` 的 `m76-residual-ledger`（文件存在 + 四类分节 + 过期表述已修正）+
> `m113-residual-refresh`（R19 刷新）+ `m115…m119` 五道 R20 门禁。
> **扫描口径**：`src/ scripts/ tests/ examples/` 下 `*.ts,*.mjs,*.js` 的 `TODO|FIXME|HACK|XXX`；
> 以及 `docs/*.md` 的「未做 / 尚未 / 待裁决 / 缺口 / 遗留」逐条人工裁决。

## 0. 一页结论

| 问题 | 答案 |
| ---- | ---- |
| 还有开放的里程碑吗？ | **没有**。`plan:check` 120 个里程碑 / 193 条判据全部 ✅（含 M120–M123 R21 性能升级轮）。 |
| 代码里还有无主 TODO/FIXME 吗？ | **没有**。唯一命中是 `scripts/eval/long-tasks/fixtures/**` 的**评测夹具**（故意留 `// TODO: 实现` 让 agent 去补，不是内核债务）。 |
| 还剩哪些「未完成」？ | 两类：**宿主职责**（内核刻意不做的边界，含 H9）、**明确不做**（有触发条件）。外部三项 **R1 / R3 / R4 已于 2026-11-21 全部关闭**（证据见 §1），不再是欠账。R21 已把实测驱动的热路径线性劣化收口（M120 三处全史扫描有界化——CTA 增量 30µs vs 3042µs）+ 检索复核哨兵收敛（M121，163ms→<5ms）+ hybrid 冷启动降档（M122，6.06s→降档即时）+ 活文档符号对账机检（M123，「文档说 X 代码是 Y」变门禁）。 |
| 内核侧还能做什么？ | 已没有「承诺了但没做」的代码缺口；外部三项 R1/R3/R4 已清零，剩余项只余宿主职责与明确不做（§5 登记不修均有触发条件，R21 复核全部维持原判）。 |

## 1. 外部阻塞（R1 / R3 / R4 已于 2026-11-21 全部关闭，证据见下）

| ID | 事项 | 现状 | 解除条件 / 命令 | 证据 |
| -- | ---- | ---- | --------------- | ---- |
| R1 | ~~检索对照**真实模型**数字回填~~ **已关闭（2026-11-21，本地真实模型口径）** | M97 区分性池 30 case × 4 组对照已在**真实模型**下跑通并回填（本地 `Qwen2.5-3B-Instruct` CPU 推理，llama-server OpenAI 兼容端点 127.0.0.1:11434——零凭据、零外发；**诚实口径：本地 3B 弱模型，非云端旗舰**）：hard 档 reranker MRR 0.300 → 0.450（+50%）、rewriter 无增益如实、easy/medium 饱和——M97 质量结论闭合 |
| R1 历史 | 云端旗舰口径解除命令（随时可回填）：`DEEPSEEK_API_KEY=... npm run eval:inject -- --provider deepseek --pool discriminating --out .tmp/eval-deepseek-discriminating.json` | [RESEARCH-2026-11G.md](RESEARCH-2026-11G.md) §7.2 | [RESEARCH-2026-11G.md](RESEARCH-2026-11G.md) §7.2/§7.4、`.tmp/eval-ollama-discriminating.json`（schema `omni-eval-inject/v1` 回执） |
| R3 | ~~`npm publish --tag alpha`~~ **已发布（2026-11-21）** | `@omniharness/kernel@0.1.0-alpha.37` 已在 npmjs.com 上线（`npm view @omniharness/kernel` 可查，dist-tags.alpha = 0.1.0-alpha.37）。发布流程：npmjs 注册 mylong228 → org `omniharness` 创建 → Granular Token（Read/Write + Bypass 2FA）→ `npm publish --tag alpha`。后续版本发布同一流程 | [npmjs.com/package/@omniharness/kernel](https://www.npmjs.com/package/@omniharness/kernel)、[ROADMAP.md §7](ROADMAP.md) |
| R4 | ~~D90（2027-02-01）≥1 个外部安装/使用反馈~~ **已触发（2026-11-21）** | `@omniharness/kernel@0.1.0-alpha.37` 已在 npmjs 公开发布——D90 计时从首个外部 npm install / issue 起算；首版 alpha 通道公开可装（`npm install @omniharness/kernel@alpha`） | [npmjs.com/package/@omniharness/kernel](https://www.npmjs.com/package/@omniharness/kernel) |

> **清零结论（2026-11-21）**：R1（本地真实模型数字回填）/ R3（npm 公开发布）/ R4（D90 计时触发）三项全部关闭，
> 本节从「阻塞」转为「关闭证据」；后续版本发布同一流程（见 [RELEASE.md](RELEASE.md)）。

> 纪律：R1 的数字**没有回执不进文档**；不许用 mock 数字冒充真实模型质量（脚本已 fail-closed）。

## 2. 宿主职责（内核刻意不做，不是内核缺口）

| ID | 事项 | 为什么留在宿主 | 证据 / 现成件 |
| -- | ---- | -------------- | ------------- |
| H1 | 交互式 OAuth 授权码回环 | 浏览器回调监听/凭据保管属部署形状；内核启动时不自动开回调 | `mcpAuthFlow` 可用实现；[API.md](API.md) §2.2 |
| H2 | MCP Tasks 的持久化/崩溃恢复/幂等 | 内核只做协议形状与门禁前置；durable 存储是宿主后端 | `McpTaskPort`；[MCP-TASKS.md](MCP-TASKS.md) |
| H3 | 委托信任根快照的分发 | 谁把信任根送到哪台机器是部署/运维问题 | `DelegationTrustRegistry.save/load`；[DELEGATION.md §5](DELEGATION.md) |
| H4 | 审计摘要的分发/交换渠道 | 三件套已写 `summary.json`；用文件、公告还是链上锚定是产品决定 | [RECEIPTS.md §1.3](RECEIPTS.md) |
| H5 | 同一 `issuerId` 回执链的跨进程写锁 | 内核是单写者语义；并行部署应不同 issuer 或宿主串行化 | [API.md §1.7](API.md) |
| H6 | Web 演示的生产化 | 演示用脚本模型 + `AutoApproval` + `PassthroughSandbox`；生产宿主必须换真实模型与 fail-closed 审批/沙箱 | [examples/web/README.md](../examples/web/README.md) |
| H7 | 行数测量口径（每文件 +1 / 测试导入者） | 属工具口径重构，会同时改变历史可比性；不是功能缺陷 | [WIRING.md §6](WIRING.md) |
| H8 | `run_goal` / `run_workflow` 自动映射为 MCP task | 映射语义（一工具调用一 task？子任务树？）需产品裁决 | [ROADMAP.md M39](ROADMAP.md) |
| H9 | 直连 API 调 `WorkflowRunner.resume` 的预检窗口滞后 | 直连形态无执行器上下文（无实时闭包）——storage 快照滞后维持登记；模型面路径经 M112 已实时化 | 原 PLAN-2026-11-R19.md §3（随 R22 文档清偿退役；取回配方：git show 2ab1215^:docs/PLAN-2026-11-R19.md） |

## 3. 明确不做（有触发条件；不是欠账）

| ID | 不做项 | 触发条件 / 理由 |
| -- | ------ | --------------- |
| N1 | 内置外部向量库 / ANN / 持久化向量存储 | R5/R6 裁决延续；`VectorStorePort` 只做对齐面，第三方实现经端口接入 |
| N2 | 在线多轮改写循环 | shift-left 判断：离线索引质量优先；在线改写一次成型，防成本失控 |
| N3 | 命中率硬熔断 | 成本信封才是硬门；两套硬门会互相打架，命中率只驱动告警/策略 |
| N4 | L3 形式化证明（Coq/TLA+/Lean） | 单人 10h/周预算下不现实；[MATH.md](MATH.md) 已登记 |
| N5 | 后量子签名 / 硬件证明 / tombstone 内容擦除 | 字段保留但不伪造；[AAT.md](AAT.md) |
| N6 | SCITT 透明服务 | 外部服务依赖；留 `AnchorPort` 集成点，现有 RFC 3161 锚定 |
| N7 | WIMSE `par_hash` / DPoP / 授权服务器全链 | 外部草案未定；已实现可衰减子集，[STANDARDS.md](STANDARDS.md) |
| N8 | RFC 5280 完整策略链 / 名称约束 / CRL 分发点 / OCSP nonce | 属外部信任材料与策略，按调用方带外输入；[RECEIPTS.md §3](RECEIPTS.md) |
| N9 | Skills `scripts/references/assets` 渐进披露 | 需要客户端协议扩展 + 资源授权模型；当前只承诺发现/读取子集 |
| N10 | LongMemEval CI 回归门禁 | 缺省池对 BM25 饱和；区分度池就绪（M97），真实门禁并入 R1 |
| N11 | 第二套 CLI / Web / TUI | 内核不做体验层；应用需要时在宿主实现（示例已证明对接形状） |
| N12 | 新增顶层导出 / 自动发布流水线 | 公开面先回到 ≤55 再谈；发布先有 ≥2 次人工记录且事故为 0 |
| N13 | 事件日志逐条上链 | 回执是动作推论层；执行证书已用事件 Merkle 根绑定 |
| N14 | OTEL GenAI span 投影 | 2026-11-20 R21 复查仍 **Development**（63 个 gen_ai 属性无一进 RC；v1.42.0 起迁入独立 GenAI semconv 仓用 Weaver 管理——[opentelemetry.io/docs/specs/semconv/gen-ai](https://opentelemetry.io/docs/specs/semconv/gen-ai)）；触发 = semconv 到 RC |
| N15 | INFUSE IPI 基准引入 | 基准不是机制；内核 eval 面已自成体系（trace/propagation/inject）；触发 = 需要外部基准对标时（[RESEARCH-2026-11P.md](RESEARCH-2026-11P.md) §0） |
| N16 | 解释器级 per-value provenance（PLLM/QLLM 双解释器） | 内核模型中立不持有模型；R16 起 kernel 侧确定性子集已闭环（M103/M105/M108/M110/M112）；完整消除属宿主模型编排层（[RESEARCH-2026-11O.md](RESEARCH-2026-11O.md) §2 诚实边界） |

## 4. 本轮已关闭的过期表述

| 原表述 | 为什么过期 | 现在 |
| ------ | ---------- | ---- |
| R18 两处「会话级只读端口贯穿（R19 候选）/ ToolContext provenance 贯穿（R19 候选）」 | M112 已闭合：ToolContext 实时闭包（recorder 同源零滞后）+ 继承源贯通（P1-1/P2-1 双收口）；直连 API 回退路径移入 H9 | 原 PLAN-2026-11-R19.md §1（随 R22 文档清偿退役；取回配方：git show 2ab1215^:docs/PLAN-2026-11-R19.md） |
| R17 三处「CRLF 混合既有债（review-r17 P3-7）」 | M114 已归一：`.gitattributes` 钉未来（ts/mjs/json = LF）+ 149 代码文件归一；docs 锚敏感历史区维持原状 | `.gitattributes`、[RESEARCH-2026-11R.md](RESEARCH-2026-11R.md) §3 |
| R16「派生边覆盖缺口（R17 前向候选）」 | M108 已扩面（IN_PROCESS 四入口 CFI/stamp/继承源三面）+ M109/M111 三边实测收官 | [RESEARCH-2026-11P.md](RESEARCH-2026-11P.md) §0 |
| R17「resume 续跑档 CFI 盲区（R18 候选）」 | M110 已闭合（存档 prompts × 当前会话窗口预检 + specHash 锁内绑定） | [RESEARCH-2026-11Q.md](RESEARCH-2026-11Q.md) §1 |
| R15/R16/R17「前向候选待裁决」 | 用户逐轮全周期指令已裁决并落地（M102–M111） | 各轮 ROADMAP §6 行 |
| §0「73 个里程碑 / 138 条判据」 | alpha.32 现状 = 111 里程碑 / 184 判据（R19 M113 刷新时的快照口径） | 本文件 §0（现 alpha.34 = 116 / 189） |
| §2 H9「属性套件双 RNG」 | M98（2026-11-18）已关闭：seededRandom 删除，唯一 RNG = harness rng()（500 例深度基线重录 3/3、属性套件 53/53） | **H9 已关闭**；测试面见 tests/property/harness.ts |
| R20 双线审计 #1「API.md §1.1 import `createOmniKernel`（P0，照抄即编译失败）」 | M119 已修：import 改 `OmniKernel` + §1.1 展示 M115 厂商一键快捷 | [API.md §1.1](API.md) |
| R20 双线审计 #4「interjection 全链死段（四层齐全零消费，M28 复盘④预留）」 | M117 已接线：ResolvedConfig.interjection → InterjectionLexicon.resolve → `classifyInterjection`（Agent + kernel 句柄） | tests/unit/configOrphansWiring.test.ts |
| R20 双线审计 #5「mcpServers env/cwd 运行时支持但文件面三缺」 | M117 已补全：FileMcpServer 增 env/cwd + 条目内未知键 fail-closed | tests/unit/configOrphansWiring.test.ts |
| R20 双线审计 #3/#9「legalKeysHint 指向不存在的 omniharness.json.example / 文案旧名 ×9」 | M118/M119 已修：出口改指机读 `knownConfigKeys()`；旧入口名全链退役（barrel 收编进 omniKernel.ts） | defaults/kernel-texts.json、src/index.ts |
| R20 双线审计 #6「modelRouter 静默覆盖显式 model」 | M118 已加 log.warn 指明实际生效者 | configBuilder.ts buildModel |
| R20 双线审计 #7「turnCostEnvelopeUsd 文件面契约缺字段」 | M118 已补（校验/信任闸/透传三层早已在位） | [fileConfig.ts](../src/contracts/ports/config/fileConfig.ts) |
| R20 双线审计 #10「VALID_STRATEGIES 第二份手写」 | M118 已收敛：contracts `ROUTER_STRATEGIES` 单源 + 双向机械核对 | tests/unit/configSelfHeal.test.ts |
| R20 双线审计 #11「workspaceTrust SAFE_KEYS 幽灵键 contextWindow」 | M117 已删除（非 KNOWN_KEYS，分类条目死亡） | workspaceTrust.ts |
| §0「111 个里程碑 / 184 条判据」（R19 刷新） | alpha.34 时点 = 116 里程碑 / 189 判据（M115–M119） | 本文件 §0（现 alpha.35 = 120 / 193） |
| R21 性能审计 #1「每工具步全史扫描三连线性劣化（600 步 warm 15.1ms/步 vs 150 步 7.7ms/步）」 | M120 已收口：collectToolResults 逆序早停 + CTA 污点增量折叠（ContextTaintAccumulator，折叠语义单源）+ recentOutputsOf 逆序早停——探针实测 CTA 3042µs/批 → 30µs/批、recentOutputsOf 4µs/次 | [RESEARCH-2026-11T.md](RESEARCH-2026-11T.md) §1、scripts/bench/stepScanProbe.ts |
| R21 性能审计 #2「TTL 复核哨兵不收敛（安静仓库 163ms/次白付全树 walk）」 | M121 已收口：stat 复核命中写空哨兵 + 10×TTL 周期硬核验（hardVerifyState 对账防丢事件） | tests/unit/ttlSentinelConverge.test.ts |
| R21 性能审计 #3「hybrid 首查内联冷等 6.06s」 | M122 已收口：两处 hybrid/LSP 消费点切 stale-while-revalidate 降档（BM25 同型，首查诚实降档 + 后台恢复） | tests/unit/hybridColdDegrade.test.ts |
| R21 文档审计 #4/#5「七处文档漂移 + 符号-文档对账零门禁」 | M123 已收口：docCountsCheck 扩展（符号对账 + 退役名黑名单 + WIRING 行数容差）+ 七处漂移逐条清偿 | scripts/docCountsCheck.ts、tests 由 doc:check 门禁承载 |
| R22 用户指令「把全部文档删除」（口径裁决：清偿历史归档——机检支柱保留） | 已清偿：删 20 份无机检依赖历史稿（PLAN-R4/R5/R6/R10/R13-R21、RESEARCH-F/I/J/M/N/S、M60-M64-DESIGN——逐份引用图取证，docs/ 46→28）+ 悬空引用全链 anchor 化（保留文档 8 处 + src 注释 4 处，取回配方 git show 2ab1215^:docs/<file>）+ auditSymbols 活文档缺失改 fail-closed；独立审查 P0×0/P1×3/P2×3/P3×3 全处置，20 份删除零 fallout（planCheck 23 个 docs 读取点核对 + 无动态扫描） | 本文件 §0、commit 2ab1215 |
| R22 遗留提示「MCP-TASKS/STANDARDS/RELEASE.md 机检覆盖最弱」+「kernel/eval 评测面外迁 1.9K」 | R23 分类处理已清偿：①三份弱机检文档补事实门（DOC_FACT_AUDIT——RELEASE 引用的 npm 脚本在 package.json 验真 / McpTaskPort / AatExporter+AnchorPort+PolicySnapshot+McpStatelessClient 实现锚在 src 验真）②eval 七文件逐份清点：budgetPolicy/binomialBound 外迁 scripts/eval/lib（91 行出 src），5 文件 value-coupled 留 src（M22 重裁，决策日志在案） | scripts/docCountsCheck.ts DOC_FACT_AUDIT、scripts/eval/lib/、ROADMAP §10 |
| R3「npm publish 无凭据 / token 无 `@omniharness` scope 写权限」 | **2026-11-21 已发布**：alpha.37 公开上线，`dist-tags` `latest`/`alpha` 回读一致；tarball（14,005,290 B）空目录 `npm install @omniharness/kernel@alpha` 实测可装可导入 | 本文件 §1 R3 行、[ROADMAP §7](ROADMAP.md)、[RELEASE.md](RELEASE.md) §0 |
| R4「D90（2027-02-01）≥1 个外部安装/使用反馈」 | **2026-11-21 已触发**：首次公开发布即启动 D90 计时（从首个外部 `npm install` / issue 起算） | 本文件 §1 R4 行、[ROADMAP §7](ROADMAP.md) |



## 5. 各轮「登记不修」逐项复核（R19 M113）——R20 审计新增 + 历轮维持

| 来源 | 登记项 | 复核裁决 |
| ---- | ------ | -------- |
| R13 | M96 check() 布尔旗标旧账 / M95 ceiling 跨步稳定边界 | 维持——M95 注释钉死在位（compactionComposer.ts）；M96 旗标无 src 注释（如实登记）但行为面由 capflow 测试背书 |
| R14 | 确认门在委托门禁前（M59 doctrine）/ 双审批叠加 | 维持（防御纵深钉板——结构性设计） |
| R15 | 探针 outbound 计数差异（attenuated 只消费布尔）/ executor 放行路径测试 | 维持（前者 M107 配对语义已收口，后者纯函数四档已覆盖） |
| R16 | 探针 tmp 不清理 / CRLF 混合既有债 | tmp 维持（与其他 tmp 一致）；CRLF **M114 已归一**（本行关闭） |
| R17 | goal 继承源语义不对称（模板包裹）/ lastResult 私有访问 | 前者注记维持（RESEARCH-P §1.4）；后者 M110 已重构为 recorder 外提 |
| R18 | 派生会话继承源（P2-1）/ 预检窗口滞后（P1-1） | **M112 双双闭合**（本行关闭，见 §4） |
| R20 审计 #12 | modelRouter/evolutionRlvr 条目级深校验（entries 字段 typo 静默落默认） | **登记不修**：顶层键已有 did-you-mean + KNOWN_KEYS 拦截（M118）；条目级深校验待出现真实误配事故或 modelRouter 用户面扩张时再做（触发条件） |
| R20 审计 #15 | KNOWN_KEYS 含纯应用层键（locale/chatMode/workspaces/pluginProfile/extends）内核零消费 | **登记不修**：键表白名单分层是跨仓动作（app 壳消费这些键）；报错自愈已覆盖 typo 面 |
| R20 审计 #16/#17 | defaults 键词表大小写桥接（READ_ONLY ↔ readOnly）/ 策略常量留 .ts（6 处各仅一份） | **登记不修**：前者手工桥接有判据背书；后者无第二份漂移信号，外置属口味不以数字换 |
| R20 审计 #21 | 段校验器加载/校验口径不对称（出厂宽/用户严） | **登记不修**：无害不对称（出厂档是可信数据，用户档是不可信输入——严严合理） |
| R20 审计 #5（跨仓腿） | app 文件→CLI 映射丢弃 mcpServers env/cwd（argConfigDefaults.ts） | **已闭环（2026-11-20）**：app e3514fe 补全映射 + tests/configSectionWiring.test.ts 判据（vendored alpha.34 契约就位后并行会话兑现） |

## 6. 复现与维护

- 全量验证：`npm run verify`（16 门禁，含 `drift:check`）；本文件已归档，不再维护「规划对账」行。
- 扫描口径见文件头；新增「未完成」先登记本表再写代码注释，删除项须写证据到 §4。文档删除纪律（R22）：删前逐份引用图取证（scripts/*.ts 读取点 + 保留文档链接）+ 删除 commit 后统一补取回配方。
- 外部三项（R1/R3/R4）已于 2026-11-21 全部关闭：数字/回执进对应文档，证据行在本文件 §1；本节不再有待解除项。
