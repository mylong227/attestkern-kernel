# 2026-11 预研 T：R21 升级方案（性能升级轮：每工具步扫描有界化 / 检索复核哨兵收敛 / hybrid 冷启动降档 / 活文档符号对账机检）

> 依据用户指令「进一步的优化升级，整体大升级」+ R21 前双线审计（性能/效率面实测驱动 +
> 遗留清偿/文档机检面，22 条发现全取证）。R20 已收口集成面 DX；本轮押**热路径性能**
> 与**文档机检制度化**——alpha.34 基线 verify 16 门全绿（116 里程碑 / 189 判据）。

## 0. 审计总账（逐条取证，实测口径见 §1）

| # | 级别 | 发现 | 证据 | 处置 |
| ---- | ---- | ---- | ---- | ---- |
| 1 | **P0** | **每工具步「全史扫描三连」随回合长度线性劣化**：growthProbe 实测压缩开启下 600 步 warm 15.1ms/步 vs 150 步 7.7ms/步（≈2×）；分量 scanProbe @8k 事件 ≈6.5ms/步：① stepRunner.ts:148 `ToolCallPairs.of(allEvents())` 全量建索引只为本步几条结果（3080µs）② stepToolExecutor.ts:180 CTA shadow（缺省开）每批 `ContextTaint.fromEvents(全史)` 重建（2998µs）③ toolOutputLeak.ts:74 `recentOutputsOf` 全史正序扫取最近 10 条，且 capflow 闭包（:167）**每次工具调用**读时求值 + :365 派生信道重复（394µs/次） | 三处全史消费点全取证；实测脚本 growthProbe/scanProbe | **M120**（逆序早停 + 增量折叠，~50 行） |
| 2 | **P1** | **TTL 复核哨兵不收敛**：corpusIndexCache.ts:186-193 `tryStatReuse` stat 复核命中后写**非空** statSig（哨兵 `''` 只在 changedPaths 路径写入）⇒ watcher 干净也每 TTL 全树 walk+stat——实测本仓 1675 文件 **163ms/次**（2400 文件 220ms，~0.09ms/文件），BM25 路后台仍是同步停顿、hybrid 路内联进步延迟 | tryStatReuse 取证（stat-reuse 回写 statSig） | **M121**（命中后写 '' 哨兵 + 10×TTL 周期硬核验防 watcher 丢事件，~15 行） |
| 3 | **P2** | **hybrid 首查内联冷等 6.06s**（repoMapContextEngine.ts:378,470，本仓 1675 文件实测 getAsync 冷建）；BM25 路已是「首步降级 + 后台恢复」同型 | 实测 getAsync 冷建 | **M122**（BM25 同型降档搬到 hybrid，~15 行） |
| 4 | **P1** | **文档漂移 ×7**（R20 只修 API.md + 三份活文档，其余没扫）：① BOUNDARY.md:105-107 A2A 段整体失实（a2a 树已删，configFactory 注明生产路径不可用）② README.md:99 幽灵符号 ×3（payloadHashOf/GENESIS_HASH 零命中，jcs 实名 Jcs）③ WIRING.md 残留 createOmniKernel ×3 ④ WIRING 深路径 324→341 + §1/§2 不可达数自相矛盾 ⑤ 零入边处置表行数过期 ×3 ⑥ ROADMAP.md:814 幽灵问题码 LEDGER_TORN_TAIL + m17 判据引用已删路径 ⑦ API.md:21 jcs 大小写 | 逐条取证 | **M123** |
| 5 | **P1** | **符号-文档对账零门禁**：docCountsCheck 只查 README/BOUNDARY 计数——本轮全部漂移类都是机检盲区（458 个反引号标识符候选本轮复扫误报为零；白名单仅 ~15 条） | docCountsCheck 现状 | **M123**（符号对账 + 退役名黑名单 + WIRING 行数容差，scripts ~200 行——不占 src 预算） |
| 6 | P3 | M93 monotonic 缺省未翻（tools 复用 0.8197 vs 1 已 A/B，卡真实模型对照——凭据阻塞） | toolExposurePlanner.ts:161 | 维持登记（借 M115 真实端点是解除路径） |
| 7 | P3 | M8-P3「分片让出」可带数重审（剩余暴露面仅无递归 watch 平台 + >512 变更回落） | corpusIndexCache.ts:229 | 登记前向候选（最低优先级） |
| 8 | P3 | 跨仓：app argConfigDefaults.ts:24-30 丢弃 mcpServers env/cwd（vendored alpha.34 已就位，映射补 2 行 + 判据 10 行） | app 仓取证 | **M124**（跨仓 m2-consumer，不占内核 src） |

**健康面确认（不动）**：M8 三短路在位（snapshot 0.00005ms/次 / 指纹 WeakMap / schema 身份缓存）；启动 70-104ms 无同步重活（嵌入懒加载、语料 stale-while-revalidate）；内存上界全在位（2.077× 滞留比）；bench 无休眠债（retrievalSupply 0.1612ms/次与 R5 同档）。

## 1. 实测数字（R21 审计，确定性复现脚本临时目录已验证）

| 探针 | 数字 |
| ---- | ---- |
| startupProbe | `OmniKernel.create`（workbench 关）70-104ms；ConfigFactory 20-40ms；Runtime 0.2-0.6ms |
| growthProbe | 600 步 warm 15.1ms/步 vs 150 步 7.7ms/步（≈2×，压缩开启） |
| scanProbe @8k 事件 | collectToolResults 3080µs + CTA 全史重建 2998µs + recentOutputsOf 394µs ≈ **6.5ms/步** |
| ttlProbe | 安静仓库 1675 文件 revalidate **163ms/次**（2400 文件 220ms） |
| hybrid 冷建 | 1675 文件 getAsync 冷建 **6.06s**（内联阻塞首查） |

## 2. 升级路线裁决

**路线选择**：R20 押接入摩擦（DX），R21 押**热路径性能**——P0 的线性劣化随会话长度增长
（agent 长任务 = 本内核主场景），600 步省 ≈4s 且消除劣化斜率；配套把「文档说 X 代码是 Y」
从抽查变门禁（M123），R20 类漂移不再复发。**为什么不做的**：M93 monotonic 翻缺省
（凭据阻塞，R1 维持）；M8-P3 分片让出（暴露面已收敛到两个回落态，收益不抵行数）；
KNOWN_KEYS 分层（跨仓动作，随 app 侧工单顺带）。

## 3. 里程碑设计（M120–M123）

| 里程碑 | 一句话 | 预估 |
| ---- | ---- | ---- |
| M120 每工具步扫描有界化 | ① collectToolResults 逆序早停（去全量索引）② CTA 污点会话级增量折叠（ContextTaintAccumulator，fromEvents 收敛为同一折叠）③ recentOutputsOf 逆序早停——三处行为逐位等价，判据 = 属性级等价测试 + bench 探针在位 | ~+55 |
| M121 检索复核哨兵收敛 | stat 复核命中写 '' 哨兵（watcher 为脏源）+ 10×TTL 周期硬核验 | ~+18 |
| M122 hybrid 冷启动降档 | BM25 同型「首步降级 + 后台恢复」 | ~+18 |
| M123 活文档符号对账机检 | docCountsCheck 扩展（符号-文档对账 + 退役名黑名单 + WIRING 行数容差）+ 七处漂移清偿 | scripts ~200（src 0） |

预算红线：src 167,192 / 167,500 余量 308；预估净 +91 ⇒ **不动 cap**。判据四道新门
（m120/m121/m122/m123）。M124（app 跨仓）走 m2-consumer 人工行，不占内核里程碑。

## 4. 顺序与提交

docs(research) 注册 → M120 → M121 → M122 → M123 → RESIDUAL 刷新 → review 收口 →
release alpha.35。每步 verify 全绿。

## 5. 诚实边界

- M120 三处修复的等价性靠**属性级测试**（随机事件流 × 随机批次切分 ⇒ level/merkleRoot/
  systemPromptDigest/结果序逐位一致）钉住；性能数字是 bench 证据（非 verify 门）。
- CTA 增量折叠的游标语义：事件流收缩（M86 回滚）⇒ 全量重折（重置游标），保守方向。
- M121 的 10×TTL 硬核验是**防 watcher 丢事件的安全网**（周期可内聚配置）；watcher 脏
  路径行为不变（既有单测背书）。
- M122 降档 = 首查不等冷建（注入缺失一步，与 BM25 路同型诚实标记），后台建完自动恢复。
- M123 符号对账白名单 ~15 条（env 变量名/scripts 问题码/外部标识）；退役名黑名单先收
  `createOmniKernel` 一条（拦 R20 全类复发）；ROADMAP/PLAN/RESEARCH 历史记录区不扫
  （历史表述合法保留）。
