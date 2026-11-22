# 2026-11 调研底稿 H：结构可靠性收口与下一层优化规划（R7 底稿）

> **性质**：调研底稿 + R7 轮总结 + R8 前向规划。规划源仍是 [ROADMAP.md](ROADMAP.md)。
> **时点**：2026-11-14；基线 `0.1.0-alpha.18` + R6 批次（M60–M68）。

## 0. 一页结论

1. **R6 批次二手审查（8 commit 全量 diff + 干净检出编译复核）**：P0×1（M66/M67 契约字段漏提交——干净检出不可编译，暴露「字符串存在性 gate 对编译缺口零检出力」的机检盲区）+ P1×1（台账累计口径把「未上报 cached」按 0 命中混入——命中率告警系统性失真）+ P2×10。全部清偿（b9c325a / 3f59148 / 本批），**纪律增补：改 contracts 必须进同 commit 显式 add 清单首行**。
2. **上帝类收口**：`god:report` 三 [类>700] 全部消除——Agent 803→604（`AgentTurnFinalizer` + `AgentStepAssembler`）、ConfigFactory 727→668（`EmbeddingStackAssembly`）、CorpusIndexCache 715→627（`CorpusIndexFactory` + CacheEntry 归属工厂消类型环）。装配体逐字搬迁，1514 测试全绿。
3. **固定文本配置化审计结论**：中文文案门禁（`kernelTexts.test` 反硬编码扫描）已覆盖全部 src；本轮新增 prompt（queryRewritePrompt/rerankPrompt）全部外置 harness-texts 且 Shape 同步；ASCII 问题码/诊断 detail 属机读面（不属文案域）。**无残留清偿项**——文案域治理闭环成立。
4. **R8 前向候选已裁决并落地**：M69–M72（R7 批次）+ M73–M75（应用侧收尾：真实回填/SSE-Web/路由对照），见 §4/§7。

## 1. R7 实施记录（账实）

| 项 | commit | 内容 |
| ---- | ---- | ---- |
| P0-1 契约字段补提交 | b9c325a | `RetrievalContextPolicy.rewriter/rerank` + `scoreInjection` 参数 + §10 M66–M68 补账（+328） |
| 上帝类收口 | 5cba2db(edb2618) | 三类拆分 + m19/m63/m64/m65/m66/m67/m68 判据随事实搬家重钉 + §10 162K→164K |
| P1-1 台账口径 | 3f59148 | Σ/Σ 只收同时上报 prompt+cached 的读数 + 分因透传 `cachedPromptTokensReported` |
| P2 批次 | 本批 | reranked 序变化口径 / 降档跳过改写（联动一致）/ 组合子 keys 由 fields 派生 / totals 浅拷贝 / RerankPort 注入边界注 / queryRewrite.test 注入边界用例（M68 阵容扩编） |

## 2. 机制修正（诚实边界，实施前裁决）

- **尾段节流裁撤**（R6 实施时修正）：尾消息恒在新增历史之后，尾字节稳定不延长 provider 可缓存前缀——命中率的可行面只有观测（M65）。
- **规则版查询改写裁撤**：`TaskQueryDeriver` 已拼接 ≤3 条消息，指代回填与派生冗余。
- **两次修正合计省 9h**，且避免了两个 no-op/低值机制进入行为面——「先复核机制、后动手」纪律的直接收益。

## 3. 机检盲区与增补（P0-1 的教训）

字符串存在性 gate（`includes` 判据）对「契约字段漏提交」这类编译缺口零检出力——脏工作树上 verify 全绿 ≠ 干净检出绿。增补：①contracts 修改进 commit add 清单首行（纪律）；②**已落地（M71）**：`npm run clean:tsc` 在临时 worktree 的 HEAD 干净检出上跑双配置 `tsc --noEmit` 并接入 verify 链；CI 直接复用 `npm run verify`，不再需要单独裁决。

## 4. R8 前向候选（已裁决并落地：M69–M75）

> **状态（2026-11-14）**：M69–M72 已由 R7 批次落地；M73–M75 为应用侧收尾
> （检索真实回填 / SSE-Web 对接面 / 多模型路由质量对照），见 §7。下表保留当初的候选与判据草案。

| 候选 | 内容 | 预算 | 判据草案 |
| ---- | ---- | ---- | ---- |
| M69 检索质量对照自动化 | `npm run eval:inject`：LongMemEval 注入模式（改写/精排 on/off 对照）跑批 + JSON 落盘 + 数字回填 RESEARCH-G §7——真实模型部署时的**一键对照**面 | 6 h | `m69-eval-automation` |
| M70 多会话检索供给压力 | 多会话并发 × 检索供给 on 的内存/延迟压力（M56 缓存 + M60 供给 + M62 探针组合面）；`midSessionRatio` 供给开启对照 | 8 h | `m70-supply-stress` |
| M71 干净检出编译机检 | worktree `tsc --noEmit` 进 verify（P0-1 教训的制度化）——裁决点：verify 时长 +~40s | 3 h | `m71-clean-checkout-tsc` |
| M72 向量持久化可选适配器（广度） | `VectorStorePort`（可选依赖动态 import，同 transformers 纪律）——外部向量库经端口接入的**内核侧对齐面**（非内置实现） | 12 h | `m72-vector-port` |

## 5. 明确不做（延续）

- 外部向量库内置实现 / 在线多轮改写循环 / 命中率硬熔断（R5/R6 裁决延续）。
- 上帝类进一步拆分（三个 [类>700] 已清零；`god:report` 其余近限类按「改到即拆」纪律处理，不立专项）。

## 6. 参考来源

同 [RESEARCH-2026-11G.md](RESEARCH-2026-11G.md) §6（缓存评测 / 混合检索管线 / agentic 架构 shift-left）；本轮无新增外部调研（结构收敛为主，无新外部面）。

## 7. R8 应用侧推进记录（M73–M75，2026-11-14）

> 本节回答 §4 之后的三个「超出内核范围（§8）、需应用侧驱动」项：**对照数字真实回填**、
> **SSE/Web 对接面**、**多模型路由质量对照**。三项都按「内核只给端口/数据面，宿主侧补齐
> 体验与评测」定位落地：零新增内核导出、零 `src/` 行数、零公开面变化。

### 7.1 M73 检索对照真实回填（commit 1a0ab05）

`eval:inject` 从「mock-only 跑批」升级为双档：

- **mock 档（缺省）**：确定性适配器，质量数字饱和（20/20、MRR 1.000）——这是 case 池对
  BM25 的天花板，不是模型结论。回执新增 `modelCalls`：baseline 0 / +rewriter 20 /
  +reranker 20 / +both 40，证明两个端口真的接在供给链路上。
- **real 档**：`--provider deepseek|openai|anthropic|ollama`，端点/默认模型/凭据 env 名
  来自 `scripts/eval/models.json`；缺凭据 `MODEL_API_KEY_MISSING`、端点不可达先探活
  `MODEL_UNREACHABLE`，两条都退出码 2，**绝不回退 mock 冒充真实数字**。

回填槽位与命令见 [RESEARCH-2026-11G.md](RESEARCH-2026-11G.md) §7。2026-11-14 已用宿主配置的
DeepSeek 凭据跑真实档（`deepseek-v4-flash`，20 case × 四组，`modelCalls` 0/20/20/40）：四组
recall@k 与 MRR 均为 1.000——与 mock 同样饱和，说明该 case 池对 BM25 无区分度；本次只解除
「真实 provider 行仍为空」，检索质量结论仍待有区分度的数据集（N10）。详见 G §7.3。

### 7.2 M74 SSE/Web 对接面（commit 51cdcd2）

内核已有 `WorkbenchServer`（SSE / state / answers / audit），缺的是宿主侧两件事：**静态 UI**
与**启动任务入口**。`examples/web/` 补齐：

- `POST /api/tasks` → `agent.runTask(prompt, sessionId)`；同宿主串行（并发 409）；
- 浏览器 `EventSource` 订阅 `/api/sessions/:id/events?token=`（命名事件 = 事件类型）；
- `state` 投影出现 `pendingAsk` → UI POST answers → 模型继续；
- 无头冒烟 `scripts/webSseSmoke.mjs`：**SSE 6 帧**（assistant / question / session_meta /
  tool_call / tool_result / user），最终回复「完成：已按用户选择 A 部署。」，并验证并发 409。

诚实边界：演示用脚本模型 + `AutoApproval` + `PassthroughSandbox` 只适合本机；生产宿主必须
换真实 `ModelPort` 与 fail-closed 审批/沙箱。UI 是示例，不是内核体验层。

### 7.3 M75 多模型路由质量对照（本批）

`route:compare`：12 条**可判分**任务（code / reason / general 各 4；prompt 只要求输出确定性
答案，`expect` 不出现于 prompt 文本以防回显误判）× 三档 mock（cheap 0.45@2ms、mid 0.80@6ms、
premium 0.97@14ms 且每 4 次失败一次）× 七种策略。2026-11-14 任务池重建后实测：

| 策略 | 质量 | 正确/任务 | 成本 USD | 失败 | 调用分布 |
| ---- | ---- | --------- | -------- | ---- | -------- |
| round-robin | 0.750 | 9/12 | 0.00015450 | 1 | cheap:4 mid:4 premium:4 |
| least-cost | 0.667 | 8/12 | 0.00007780 | 0 | cheap:9 mid:2 premium:1 |
| by-task | 0.750 | 9/12 | 0.00011000 | 1 | cheap:6 mid:3 premium:3 |
| by-context | 0.500 | 6/12 | 0.00001830 | 0 | cheap:12 |
| by-role | 0.750 | 9/12 | 0.00015850 | 1 | cheap:4 mid:4 premium:4 |
| ucb1 | 0.750 | 9/12 | 0.00015450 | 1 | cheap:4 mid:4 premium:4 |
| health-fallback | 0.917 | 11/12 | 0.00035500 | 3 | mid:3 premium:12 |

读法：质量-成本权衡可见——`by-context` 最便宜（0.0000183）但只有 0.500；`health-fallback`
以约 19× 成本换到 0.917，代价是 3 次回退；`least-cost` 累计成本最低（0.0000778），但它的
语义是「累计成本最低」而非永远选最便宜单价。**mock 质量是构造参数**，用于验证策略按声明
的权衡工作。

> 任务池重建（2026-11-14）：旧池的期望子串是 `ANSWER-i` 且从未写进 prompt——mock / 假端点
> 按构造返回它，真实模型不可能命中，真实档质量因此恒为 0.000（口径伪影）。新池每条任务都有
> 可判分的确定性答案，mock 通过请求上的 `expect` 字段按档位质量决定是否答对；真实模型必须
> 自己算对。真实档已用本地假端点与真实 provider 分别跑通七策略。

诚实边界：UCB1 奖励含真实延迟，调度抖动会让选择在少数任务间变化（用例只断言至少探索
两个档位）；`MeteredModel` 成本 = entry 单价 × 实际 usage，不含缓存折扣与阶梯计价。

#### 7.3.1 真实模型实测（2026-11-14，宿主配置凭据）

配置：`{entries:[deepseek-v4-flash(0.3/1.2), deepseek-v4-pro(1.32/3.96)]}`；凭据取自宿主
配置 `providerKeysDpapi.deepseek`（内核 `DpapiConfig` 解密后注入，不回显/不落盘）。
七策略 × 12 任务 = 84 次真实调用（含 health-fallback 回退追加），回执
`.tmp/route-real-result2.json`（schema `omni-route-compare/v1`）。

| 策略 | 质量 | 正确/任务 | 平均延迟 | p50 | 成本 USD | 失败 | 调用分布 |
| ---- | ---- | --------- | -------- | --- | -------- | ---- | -------- |
| round-robin | 1.000 | 12/12 | 3,768 ms | 5,736 ms | 0.003183 | 0 | flash:6 pro:6 |
| least-cost | 1.000 | 12/12 | 1,638 ms | 840 ms | 0.001656 | 0 | flash:10 pro:2 |
| by-task | 1.000 | 12/12 | 3,001 ms | 1,253 ms | 0.002930 | 0 | flash:7 pro:5 |
| by-context | 1.000 | 12/12 | 948 ms | 969 ms | 0.001186 | 0 | flash:12 pro:0 |
| by-role | 0.917 | 11/12 | 4,506 ms | 3,766 ms | 0.008994 | 0 | flash:4 pro:8 |
| ucb1 | 1.000 | 12/12 | 1,688 ms | 1,119 ms | 0.002561 | 0 | flash:8 pro:4 |
| health-fallback | 0.917 | 11/12 | 2,596 ms | 2,469 ms | 0.005821 | 0 | flash:0 pro:12 |

**结论**：七策略全部真跑通，质量列现在**可判分**（每条任务都有确定性答案）。5/7 策略
12/12；`by-role`（pro 占 8 次）与 `health-fallback`（全 pro）各失手 1 题——汇总口径无法
区分是答错还是格式未命中（期望子串按 `includes` 命中），因此**不能**据此断言 pro 弱于
flash；只能说「pro 占比高的两条路径没有拿到满分」。

成本-延迟：`by-context` 最便宜也最快（$0.00119，avg 0.95 s，12 次全 flash）；`by-role` 最贵
（$0.00899，avg 4.51 s，pro 占多数）；健康降级 12 次全 pro（$0.00582）且失手 1 题——「先试
最好、失败再降级」在这里没有换来质量优势。失败列 0。

诚实边界：任务集偏易（5/7 满分），质量列对强模型饱和；要区分模型质量需要更难题集——
这是数据集边界，不是口径缺陷。

**稳定性复核（2026-11-15，同日多跑同一命令 + 逐题明细）**：

- 第 2 跑：`by-role` 从 11/12 回到 12/12；`health-fallback` 11/12；
- 第 3 跑（回执新增 `misses` 逐题明细后）：`by-role` 11/12（未命中 `task-0`），
  `health-fallback` 12/12；
- 两模型逐条单独探测 12 条任务各 1 次全中；偶数/回文两题各重复 6 次稳定命中。

读法：未命中的**策略与任务每次都在变**（by-role ↔ health-fallback，task-0 ↔ 其他），
说明 ±1 题是单次生成抖动，不是稳定质量差。该基准单次运行、无 k 重复，质量差异不具统计
显著性；成本/延迟列不受影响。`misses` 已进回执并在 CLI 尾部打印（2026-11-15 补齐），
后续要定因可直接看未命中任务 id 再单独复现。

> 教训（同日修复）：任务池重建前，期望子串 `ANSWER-i` 从未写进 prompt，真实档质量恒为
> 0.000（口径伪影）。2026-11-14 已重建为可判分任务（`expect` 不出现在 prompt 文本里），
> mock 通过请求上的 `expect` 字段按档位质量作答；同一命令重跑即得上表。

### 7.4 明确不做（延续 §5 / ROADMAP §8）

- 不在内核内置 Web UI / 第二套 CLI：示例是宿主侧代码，不进 `src/`。
- 不在内核内置模型评测结论：mock 档只验证机制，真实数字必须带 provider/凭据/回执。
- 不把路由对照做成在线自动调参：`ucb1` 已在生产路由里，本脚本只做离线对照。

> 剩余项总账（外部阻塞 / 宿主职责 / 明确不做 / 本轮关闭）见 [RESIDUAL.md](RESIDUAL.md)。
