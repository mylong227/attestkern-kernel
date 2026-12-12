# 收敛基线

> **一句话**：这份文件回答一个问题——**系统有没有在变胖，凭什么说没有**。
> 机检：`npm run drift:check`；预算：`defaults/convergence-budget.json`（单一来源）。
> 历史里程碑/调研稿在 `history/`；需要追溯时用 `git log`，不作为门禁。

---

## 1. 五条不可协商的结构规则

1. **一个副作用出口**：shell / fs / git / browser / verify / subprocess 全部经同一 `Executor`，
   强制携带 `{ signal, auditSink, sandbox, sessionId }`；任何绕过它的 spawn 视为缺陷
   （`boundary:check` 规则 7 的白名单只减不增）。
2. **一个会话聚合根**：跨回合状态（前缀计量 / 工具稳定集 / 压缩游标 / 校准 / 预算）
   挂在 `Session` 上；禁止模块级 `WeakMap` 或每回合重建关键状态。
3. **一个回合策略对象**：`TurnPolicy` 收拢步数 / 预算 / 时限 / 完成口径；
   新增能力优先做中间件，不新增 `TurnRunnerOptions` 字段。
4. **一份配置 schema**：zod 单源生成类型、默认值、校验、文档；env 只作覆盖层
   （唯一 `process.env` 直读点在 `kernelEnv.ts`，分区视图外零裸读）。
5. **一条行为基准**：真实任务的成功率 / 成本 / 步数 / 时延，是「做完了」的唯一证据。

---

## 2. 漂移预算（19 项指标，只降不升）

`npm run drift:check` 实测 19 项指标，任何一项超预算即红。完整口径见
`defaults/convergence-budget.json` 的 `note` 字段；摘要：

| 维度 | 指标 | 为什么测它 |
| ---- | ---- | ---------- |
| 体量 | `src.lines` / `src.files` / `src.exportClasses` | 防「拆文件 / 拆类」绕过行数上限 |
| 公开面 | `pkg.subpaths` | 18 条语义入口（2 根 + 16 curated），不是顶层 60 符号也不是深路径 |
| 配置 | `config.envNames` / `config.envSites` / `config.bareReads` / `config.fields` | 配置面宽度、env 单入口与分区视图外的裸读点 |
| 回合 | `core.turnWiringFields` / `core.turnLedgerWriters` | 回合装配字段宽度；回合账本之外的用量累加语句必须为 0 |
| 错误 | `errors.bareThrows` / `errors.unknownSites` | 裸抛已锁 0；未分类 UNKNOWN 错误码已清零（棘轮锁 0，新代码禁用） |
| 测试 | `tests.sourceText` / `tests.v8Ignores` | 用 lint 冒充测试的文件数；覆盖率豁免（`v8 ignore`）处数——否则「新增未测分支 → 加注释」永远绿灯 |
| 过程 | `scripts.lines` / `verify.gates` / `verify.checks` | 门禁不得反超产品代码 |
| 死代码 | `reach.indexUnreachableLines` | 子路径导出洗白不了的不可达行 |
| 文档 | `docs.bytes` | 会过期的数字不许写进文档（**机检生成的 `arch:report` 块不计**：它由 `arch:update` 随代码重算、由 `arch:check` 校验一致性） |

**上调流程**：`drift:check --update` 只下调；确需上调必须 `--force` 并在提交说明写清
「旧值为什么不可达」。禁止再把「提额理由」写进判据标题。

---

## 3. 迁移台账（全部收口）

| # | 事项 | 状态 | 落点 |
| - | ---- | ---- | ---- |
| 1 | 删除死代码与未接线栈 | ✅ | `src.*` 预算下降；零入边台账见 [WIRING.md](WIRING.md) |
| 2 | 修三条副作用旁路 | ✅ | 长时程验证 / workflow 隔离提交 / `plan_present` 全过门禁且可取消 |
| 3 | `Session` 聚合根 | ✅ | `SessionSlotRegistry` 已删除；`SessionStateStore` 存 `Session` 聚合，LRU 驱逐真正关闭 |
| 4 | `TurnPolicy` + `Executor` | ✅ 双入口 | 工具走 `ToolExecutionGate`，非工具走 `EffectExecutor` |
| 5 | 配置单源 | ✅ | env 单入口、`runtime.config` 裸读 0；配置文件 19 语义段（`ConfigFileCodec`，旧扁平兼容） |
| 6 | 文本回归 TS | ✅ | `KernelTexts.get` 调用点 0，文案在调用点内联 |
| 7 | 子路径收敛 | ✅ | 18 条（2 根 + 16 curated；深路径 0）；由 `api:check` 与导出闭包检查核对 |
| 8 | 行为基准 | ✅ | 40 fixture 摘要 + 参考解自检（`bench/behavior-baseline.json`，CI 跑）；真实模型基线 `bench/longtask-model-baseline.json` |
| 9 | 默认路径外代码 | ✅ | 索引不可达文件（数量以 `offpath:check` 输出为准）由 `offpath-policy.json` 逐文件登记；未登记即红 |
| 10 | 裸 throw 清零 | ✅ | 512 → 0（`AttestError`）；`errors.bareThrows` 棘轮锁 0 |
| 11 | 语义错误码 | ✅ | 五批迁移完成，`errors.unknownSites` 已清零并棘轮锁 0（`ErrorCode.UNKNOWN` 新代码禁用） |

**残余**：配置删减需产品决定；真实模型跑分需凭据（CI 不复跑以免产生费用）。

---

## 4. 收敛边界

体量目标已退役：无零消费字段、无未分类不可达文件；体量只受 `drift:check`
只降不升预算约束。

硬约束：`verify.gates` ≤8（已 6）、`verify.checks` ≤18、`core.turnWiringFields` ≤22、
`tests.sourceText` = 0、`envSites` = 1、`bareReads` = 0、`bareThrows` = 0；其余指标以
`drift:check` 实测为上限。顶层公开符号 60 不变；18 条子路径保留。

---

## 5. 验收命令

```bash
npm run verify           # 6 段 / 18 项叶子检查（递归口径含 build/coverage/stress）
npm run drift:check      # 19 项结构预算（只降不升）
npm run bench:behavior   # 40 fixture 摘要 + 参考解自检（CI 跑）
```

三条都绿 = 本轮收敛的机检证据集。真实模型跑分另见 `npm run eval:longtasks`（需凭据）。
