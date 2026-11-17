# 残余工作台账（R8 收尾，2026-11-14）

> **用途**：把散落在里程碑正文、调研底稿、API/WIRING/RECEIPTS 里的「未做 / 尚未 / 待 / 缺口」
> 收敛成**一份可核对的总账**。从本轮起，新增「未完成」必须登记到这里；关掉一项要写证据。
>
> **机检**：`npm run plan:check` 的 `m76-residual-ledger`（文件存在 + 四类分节 + 过期表述已修正）。
> **扫描口径**：`src/ scripts/ tests/ examples/` 下 `*.ts,*.mjs,*.js` 的 `TODO|FIXME|HACK|XXX`；
> 以及 `docs/*.md` 的「未做 / 尚未 / 待裁决 / 缺口 / 遗留」逐条人工裁决。

## 0. 一页结论

| 问题 | 答案 |
| ---- | ---- |
| 还有开放的里程碑吗？ | **没有**。`plan:check` 73 个里程碑 / 138 条判据全部 ✅（含 M73–M76）。 |
| 代码里还有无主 TODO/FIXME 吗？ | **没有**。唯一命中是 `scripts/eval/long-tasks/fixtures/**` 的**评测夹具**（故意留 `// TODO: 实现` 让 agent 去补，不是内核债务）。 |
| 还剩哪些「未完成」？ | 两类：**外部阻塞**（真实模型数字、npm 发布、外部采用）与**宿主职责**（内核刻意不做的边界）。另有**明确不做**项。 |
| 内核侧还能做什么？ | 已没有「承诺了但没做」的代码缺口；剩余项都需要凭据、外部主体或宿主产品决策。 |

## 1. 外部阻塞（内核侧已备好一键命令，缺的是外部凭据/主体）

| ID | 事项 | 现状 | 解除条件 / 命令 | 证据 |
| -- | ---- | ---- | --------------- | ---- |
| R1 | 检索对照**真实模型**数字回填 | **2026-11-14 已回填**（`deepseek-v4-flash`，20 case × 四组）：recall@k 与 MRR 四组均 1.000——缺省池对 BM25 饱和，机制闭环（`modelCalls` 0/20/20/40）已证；**区分度数据集已就绪（M97）**——`--pool discriminating`（hard 档 baseline recall 0.8 < 1.000），质量结论待真实模型跑该池 | 用区分度池重跑：`DEEPSEEK_API_KEY=... npm run eval:inject -- --provider deepseek --pool discriminating --out .tmp/eval-deepseek-discriminating.json`，数字进 RESEARCH-L §5：`DEEPSEEK_API_KEY=... npm run eval:inject -- --provider deepseek --out .tmp/eval-deepseek.json`，数字进 §7.3 | [RESEARCH-2026-11G.md §7.3](RESEARCH-2026-11G.md)、[evalInject.mjs](../scripts/evalInject.mjs) |
| R3 | `npm publish --tag alpha` | 发布「就绪」但未执行：2026-11-14 实试 `npm publish --tag alpha`，打包成功（3.9 MB / 3,671 文件）但上传被拒——`npm whoami` 401，PUT 返回 404（`@omniharness/kernel` 不在 registry，token 失效或无 `@omniharness` scope 的发布权限）。2026-11-15 加 `npm run publish:check` 前置自检（直连 registry 验 token，当前如实报 HTTP 401）+ `docs/RELEASE.md` 发布手册 + 空目录安装冒烟通过 | 签发有 `@omniharness` scope publish 权限的 npm token（必要时先创建 scope/组织）→ `npm run publish:check` 转绿 → 按 [RELEASE.md](RELEASE.md) §1–§2 发布 | [ROADMAP.md §7](ROADMAP.md)、[RELEASE.md](RELEASE.md) |
| R4 | D90（2027-02-01）≥1 个外部安装/使用反馈 | 0（尚未发布到 npm） | 发布 + 外部消费者实际安装/开 issue | [ROADMAP.md §2](ROADMAP.md) |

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
| N10 | LongMemEval CI 回归门禁 | 缺省池对 BM25 饱和（真实门禁需凭据，并入 R1）；区分度数据集已就绪（M97 `--pool discriminating`，hard 档 baseline 0.8），CI 门禁仍等真实模型档 |
| N11 | 第二套 CLI / Web / TUI | 内核不做体验层；应用需要时在宿主实现（示例已证明对接形状） |
| N12 | 新增顶层导出 / 自动发布流水线 | 公开面先回到 ≤55 再谈；发布先有 ≥2 次人工记录且事故为 0 |
| N13 | 事件日志逐条上链 | 回执是动作推论层；执行证书已用事件 Merkle 根绑定，逐条上链会重复且放大体积；[RECEIPTS.md §4](RECEIPTS.md) |

## 4. 本轮已关闭的过期表述

| 原表述 | 为什么过期 | 现在 |
| ------ | ---------- | ---- |
| `RESIDUAL §1 R1/§3 N10`「无区分度数据集」 | M97（2026-11-18）已建区分性三级池（`--pool discriminating`，hard 档 baseline recall 0.8 < 1.000，reranker MRR 0.3→0.8）——数据集半句过期；真实模型回填仍等凭据（R1 不变） | R1/N10 行已改指 RESEARCH-L §5 |
| `RESIDUAL §2 H9`「属性套件双 RNG」 | **H9 已关闭**（2026-11-18，M98）：`seededRandom.ts` 删除，唯一用户 `kernelInvariants.property.test.ts` 迁移到 harness `rng()`（int 双端含语义，调用点逐一换算）；500 例深度基线重录（seed 20261115，3/3 通过）、全量属性套件 53/53 | 唯一 RNG = [harness.ts](../tests/property/harness.ts) 的 `rng()`；历史可比性口径见 RESEARCH-L §4.5 |
| `RESIDUAL §1 R2`「真实路由质量对照缺真实数字」 | 2026-11-14 任务池重建为可判分 + 真实 flash/pro 七策略跑通，质量列可用 | [RESEARCH-H §7.3.1](RESEARCH-2026-11H.md)：5/7 策略 12/12，by-role / health-fallback 各 11/12；任务集偏易的边界同节 |
| `DELEGATION.md` 抬头「尚未接入 SubagentRunner 的工具执行门禁」 | M42/M43 已接线并判据化 | 抬头改为「已接入」，§5 为准 |
| `RESEARCH-H §3`「后续可选：CI 干净检出编译步」 | M71 已把 `clean:tsc` 接入 verify，CI 直接跑 verify | 标为已落地 |
| `RESEARCH-H §1/§4`「R8 前向候选待裁决」 | 用户已裁决，M69–M75 全部落地 | 指向 §7 与 M73–M75 |
| `RESEARCH-G §1` 缺口表（改写/精排/注入 enforce/缓存联动） | M65–M68 已闭合 | 顶部加「已闭合，对照见 §7」 |
| `ROADMAP M42`「未做 跨 issuer 信任根/吊销/共享预算」 | M44 已补齐 | 改为「已由 M44 补齐」 |
| `ROADMAP M40`「未做 LongMemEval 回归门禁」 | 决策：mock 无区分度、真实门禁并入 R1 | 登记为 N10 |
| `ROADMAP M39`「未做 task 自动映射/持久化」 | 属宿主职责 | 登记为 H2/H8 |
| `ROADMAP M35/M38/M41`「scripts/references/assets 渐进披露未做」 | 属标准子集承诺 | 登记为 N9 |
| `RECEIPTS §1/§1.7`「独立 CLI 尚未接入 CMS 验签 / 仍不验证 CRL·OCSP」 | M20 后 CLI 已接 `--tsa-trust`，离线 CRL/OCSP 已实现 | 改为「未给信任输入才只核 anchors」+ 实际剩余项 |
| `RESEARCH-11B`「未实现压缩/加密/分片传输」 | M20 审计交付已补 | 标注后续闭合 |
| `WIRING §6` 三条待办 | 摘要分发是产品决定；行数口径是工具债；OAuth 是宿主职责 | 分别登记为 H4/H7/H1 |

## 5. 复现与维护

```bash
npm run plan:check          # m76-residual-ledger：本文件 + 过期表述机检
npm run verify              # 全链（含 plan:check / stress / clean:tsc）
```

维护规则：

1. 新增「未完成」必须在本文件登记，并归入 §1/§2/§3 之一；不写「以后再说」。
2. 关闭一项：从对应表删除 + 在 §4 留一行「原表述 → 现在」+ commit。
3. 外部阻塞解除后，回执/数字必须进同 commit（与回执链「无证据不上账」同一纪律）。
