# 2026-11 调研底稿 H：结构可靠性收口与下一层优化规划（R7 底稿）

> **性质**：调研底稿 + R7 轮总结 + R8 前向规划。规划源仍是 [ROADMAP.md](ROADMAP.md)。
> **时点**：2026-11-14；基线 `0.1.0-alpha.18` + R6 批次（M60–M68）。

## 0. 一页结论

1. **R6 批次二手审查（8 commit 全量 diff + 干净检出编译复核）**：P0×1（M66/M67 契约字段漏提交——干净检出不可编译，暴露「字符串存在性 gate 对编译缺口零检出力」的机检盲区）+ P1×1（台账累计口径把「未上报 cached」按 0 命中混入——命中率告警系统性失真）+ P2×10。全部清偿（b9c325a / 3f59148 / 本批），**纪律增补：改 contracts 必须进同 commit 显式 add 清单首行**。
2. **上帝类收口**：`god:report` 三 [类>700] 全部消除——Agent 803→604（`AgentTurnFinalizer` + `AgentStepAssembler`）、ConfigFactory 727→668（`EmbeddingStackAssembly`）、CorpusIndexCache 715→627（`CorpusIndexFactory` + CacheEntry 归属工厂消类型环）。装配体逐字搬迁，1514 测试全绿。
3. **固定文本配置化审计结论**：中文文案门禁（`kernelTexts.test` 反硬编码扫描）已覆盖全部 src；本轮新增 prompt（queryRewritePrompt/rerankPrompt）全部外置 harness-texts 且 Shape 同步；ASCII 问题码/诊断 detail 属机读面（不属文案域）。**无残留清偿项**——文案域治理闭环成立。
4. **R8 前向候选**（须用户裁决）：见 §4。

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

字符串存在性 gate（`includes` 判据）对「契约字段漏提交」这类编译缺口零检出力——脏工作树上 verify 全绿 ≠ 干净检出绿。增补：①contracts 修改进 commit add 清单首行（纪律）；②后续可选机检增强：CI 干净检出编译步（worktree `tsc --noEmit`），裁决权在用户（CI 面改动，§8 触发条件讨论）。

## 4. R8 前向候选（做深做精 + 广度，按价值排序）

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
