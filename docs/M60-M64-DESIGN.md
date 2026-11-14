# M60–M64 改造细节：检索供给编排 + 语义召回扶正 + 基准 + 策略面 + prompt cache

> **性质**：[PLAN-2026-11-R5.md](PLAN-2026-11-R5.md) 的实现级设计（文件清单 / 类设计 / 判据实现 / 测试清单）。
> 依据：[RESEARCH-2026-11F.md](RESEARCH-2026-11F.md) 调研裁决；M60–M64 已经用户裁决进本轮范围。
> **纪律**：缺省零行为变更；不新增顶层导出；contracts 保持叶子；实现以删冗余为先。

## 0. 公共约定（五个里程碑通用）

- **OOP 形态**：每个新文件一个主类，成员修饰符全显式，禁 `function`（一次性闭包用 const 箭头）；类型住 contracts、实现住 kernel、缺省值住 `defaults/`。
- **前缀缓存不变量**：检索注入只进 `appendDynamicTail` 的**唯一 system 尾消息**；各里程碑的「off 档」必须字节级等于当前行为（等价用例钉住）。
- **fail-closed 分层**：形状守卫（schema）→ 语义复核（跨字段/降档标记）；问题码机读。
- **判据实现**：每个判据 id 进 `scripts/planCheck.mjs` GATES，读仓库事实（文件存在 + 关键接线字符串 + 配套测试文件），形态对照 `m59-capflow` 先例（planCheck L2201-2312）。

## 1. M60 检索供给编排（RetrievalContextPort）

### 1.1 文件清单

| 动作 | 文件 | 内容 |
| ---- | ---- | ---- |
| 新增 | `src/contracts/ports/context/retrievalContextPort.ts` | 端口 + 数据类型（contracts 叶子，零 kernel import） |
| 新增 | `src/kernel/context/taskQueryDeriver.ts` | 共享查询派生类（消第二份手写） |
| 新增 | `src/kernel/context/retrievalContextSupply.ts` | 编排实现 |
| 修改 | `src/kernel/context/repoMapInjector.ts` | `deriveQueryText` 私有静态方法改为消费 `TaskQueryDeriver`（行为等价） |
| 修改 | `src/kernel/core/stepContextBuilder.ts` | `buildMessages` 接入供给；`appendDynamicTail` 接收检索段 |
| 修改 | `src/kernel/core/stepTypes.ts` | `StepRunnerDeps` 增 `retrievalContext?: RetrievalContextPort` |
| 修改 | `src/kernel/core/agent.ts` | `buildTurnRunner` 装配注入 |
| 修改 | `src/contracts/ports/config/omniHarnessConfig.ts` + `resolvedConfig.ts` + `src/kernel/config/configError.ts` | `retrievalContext` 配置段 + KNOWN_KEYS |
| 新增 | `defaults/kernel/retrieval-context.json` | 出厂缺省（mode off） |

### 1.2 数据与端口形态

```ts
/** 一条检索供给片段（注入上下文前完成来源标记与注入扫描）。 */
export interface RetrievalSnippet {
  /** 来源文档 id（RetrievalDoc.id，审计可回溯）。 */
  readonly sourceDocId: string;
  /** 后端排序得分（原样透传，不重排）。 */
  readonly score: number;
  /** 片段文本（后端已裁剪）。 */
  readonly text: string;
  /** 来源能力（沿用 M59 `SourceCapability` 语义：会话历史 = untrusted-content）。 */
  readonly sourceCapability: SourceCapability;
}

/** 供给策略（声明式数据；defaults/kernel/retrieval-context.json 出厂）。 */
export interface RetrievalContextPolicy {
  /** off = 完全关闭（缺省，零行为变更）。 */
  readonly mode: 'off' | 'bm25';
  /** 单步最多注入条数（上界，硬顶）。 */
  readonly maxSnippets: number;
  /** 注入 token 上界（TokenEstimator 口径）。 */
  readonly maxTokens: number;
}

/**
 * 检索供给端口：每步上下文组装时按预算提供会话历史检索片段。
 * 实现纪律：确定性（同输入同输出）；失败降档返回空数组并留诊断，绝不抛错上抛。
 */
export interface RetrievalContextPort {
  readonly name: string;
  supply(request: RetrievalContextRequest): Promise<readonly RetrievalSnippet[]>;
}
```

### 1.3 类设计

- **`TaskQueryDeriver`**（纯静态类）：`derive(events): string`——最近 ≤3 条真实 user 消息 + 最近一条工具失败摘要；从 `RepoMapInjector.deriveQueryText` 抽出为共享单一真源（同类逻辑第二份 = 收敛信号）。
- **`RetrievalContextSupply`**（有状态类，构造注入 `RetrievalPort` / `BudgetDegradeSignal` / `TokenEstimator`）：
  - `public supply(request)`：派生查询 → `retrieval.search(query, k)` → 每条过 `PromptInjectionGuard.scanForInjection(text, 'retrieval')`（M40 既有守卫复用，命中**丢弃**并计数，fail-closed）→ TokenEstimator 预算裁剪 → 降档联动（`BudgetDegradeSignal` 越软阈值时 `maxSnippets` 减半）。
  - `private static clipByBudget(...)` / `private static dropFlagged(...)`：内部步骤 private 显式。

### 1.4 接线与留证

- `stepContextBuilder.buildMessages`：`mode !== 'off'` 时 `await supply(...)`，片段以固定顺序段并入唯一尾消息（repo-map 段之后）；`off` 时整段跳过（字节级不变）。
- `StepRunner` 在 `requestModel` 落一条机读事件（docIds / 分数 / 来源能力 / 丢弃计数）——审计可回溯，CapFlow 后续升级（注入面 enforce）已有锚点。

### 1.5 判据实现（`m60-retrieval-context`）

GATES 读事实：`retrievalContextPort.ts` 含 `RetrievalSnippet` + `SourceCapability`；`retrievalContextSupply.ts` 含 `RetrievalContextSupply` + `scanForInjection`；`stepContextBuilder.ts` 含 `retrievalContext`；`stepTypes.ts` 含 `retrievalContext?`；`defaults/kernel/retrieval-context.json` 含 `"mode"`；`tests/unit/retrievalContextSupply.test.ts` 存在且含 `m60-retrieval-context`。

### 1.6 测试清单

| 文件 | 用例 |
| ---- | ---- |
| `tests/unit/retrievalContextSupply.test.ts` | 查询派生确定性；预算裁剪；注入守卫丢弃；降档减半；off 恒空 |
| `tests/unit/repoMapInjectorQuery.test.ts` | RepoMapInjector 改共享派生后行为等价（旧口径样本对拍） |
| `tests/unit/stepContextBuilderRetrieval.test.ts` | **off 档字节级不变**；on 档单尾消息不变量；片段顺序稳定 |

## 2. M61 语义召回扶正

### 2.1 文件清单

| 动作 | 文件 | 内容 |
| ---- | ---- | ---- |
| 新增 | `src/contracts/ports/config/semanticRecallConfig.ts` | `semanticRecall: 'off' \| 'on'` schema（`Shape.objectOf`，对照 `calibratedAutonomyConfig.ts` 先例） |
| 修改 | `src/kernel/config/configFactory.ts` | `buildEmbeddingPort` 读配置段；env `OMNI_SEMANTIC_RECALL=1` 保留为覆盖别名；缺省装配 `diskCachedEmbeddingAdapter` |
| 修改 | `src/kernel/config/configError.ts` | KNOWN_KEYS 增键 |
| 修改 | `src/contracts/ports/composition/kernelHealth.ts` + `src/kernel/bootstrap/kernelSentinel.ts` | 降档标记 `SEMANTIC_RECALL_DEGRADED`（诚实呈现，absent≠degraded） |
| 新增 | `defaults/kernel/semantic-recall.json` | 出厂缺省（off） |

### 2.2 降档链

嵌入器缺失（未配置/动态 import 失败/模型文件缺失）⇒ BM25-only 照常工作 + `SEMANTIC_RECALL_DEGRADED` 入诊断分区；**不静默假装语义在位**。开启即构造（预热保持默认关，既有 L5 纪律不变）。

### 2.3 判据与测试

- `m61-semantic-recall-config`：configFactory 含 `semanticRecall`；configError 含新键；kernelSentinel 含 `SEMANTIC_RECALL_DEGRADED`；defaults JSON 含 `"off"`。
- `tests/unit/semanticRecallConfig.test.ts`：非法值拒绝 / env 等价 / 降档标记 / off 零构造。

## 3. M62 检索质量与性能基准

### 3.1 文件清单

| 动作 | 文件 | 内容 |
| ---- | ---- | ---- |
| 修改 | `scripts/bench/run.mjs` | 探针 +1：`retrievalSupply`（索引构建 + 单查询 + 供给端到端，冷/热分离，沿用五探针方法学与 LCG 负载） |
| 修改 | `src/kernel/eval/longMemEval.ts` | 注入模式：按 M60 预算注入 top-k ⇒ 断言答案文本可及，报告 recall@k / MRR（拉取式口径不动） |
| 新增 | `scripts/bench/coldIndexStall.mjs` | 冷索引 TTL 停顿隔离探针（M8-P3 遗留补测；数据裁决「分片让出」做/不做，结论回填 RESEARCH-2026-11 §5） |
| 修改 | `README.md` | 测试计数刷新（`doc:check` 同 commit） |

### 3.2 判据与测试

- `m62-retrieval-bench`：bench 脚本含 `retrievalSupply`；longMemEval 含注入模式标记；`coldIndexStall.mjs` 存在。
- `tests/unit/longMemEvalInjection.test.ts`：注入模式 recall@k 计算正确性（合成 case 池）。

## 4. M63 上下文工程策略面

### 4.1 文件清单

| 动作 | 文件 | 内容 |
| ---- | ---- | ---- |
| 新增 | `src/contracts/ports/config/contextPolicyConfig.ts` | 策略 schema（`Shape.objectOf`）：压缩 / 外溢 / 裁剪 / 检索注入 / 记忆蒸馏 / 降档阶梯 |
| 修改 | `src/contracts/ports/config/omniHarnessConfig.ts` + `resolvedConfig.ts` + `configError.ts` | `contextPolicy` 段 + KNOWN_KEYS |
| 修改 | `src/kernel/core/agentCompactor.ts` + `stepContextBuilder.ts` | 按策略组装协作者（缺省 = 当前行为显式快照） |
| 修改 | 装配层（`BudgetDegradeSignal` 消费点） | 降档阶梯：软预算越档 ⇒ 依次收紧注入条数 / 裁剪阈值 / 压缩激进度 |
| 新增 | `defaults/kernel/context-policy.json` | 出厂缺省 = 当前行为逐字段快照 |

### 4.2 关键决策

- **缺省等价**：出厂 `context-policy.json` 逐字段等于当前隐式行为；`tests/unit/contextPolicyEquivalence.test.ts` 以固定输入对拍「策略化前后」字节级一致——M60/M61 落地后行为基线已被数字钉住（M62），策略化不引入行为漂移。
- **克制**：策略键只暴露**已实测过组合**的档位（M62 数据支撑），不做自由旋钮面板。

### 4.3 判据与测试

- `m63-context-policy`：contracts schema 文件 + `resolvedConfig` 含 `contextPolicy` + defaults JSON 存在 + 等价测试文件存在。
- `tests/unit/contextPolicyConfig.test.ts`（schema 拒绝非法值 / 未知键报错）/ `tests/unit/contextPolicyEquivalence.test.ts`（字节级等价）/ `tests/unit/contextPolicyDegrade.test.ts`（阶梯联动）。

## 5. M64 prompt cache 一等公民

### 5.1 文件清单

| 动作 | 文件 | 内容 |
| ---- | ---- | ---- |
| 修改 | `src/kernel/bootstrap/kernelSentinel.ts` + `src/contracts/ports/composition/kernelHealth.ts` | 新增 context 分区（fail-soft）：`prefixReuseRatio` + provider cache 读数字节（absent≠degraded） |
| 修改 | 事件/审计字段（`eventFactory.ts` / AAT 导出） | cache 读数入事件流与 AAT（JCS 口径同步，M29 单一真源纪律） |
| 修改 | `docs/RESEARCH-2026-11.md` §5 | 读数基线入前后对照表（优化裁决另立候选） |

### 5.2 判据与测试

- `m64-prompt-cache-evidence`：kernelSentinel 含 context 分区标记；kernelHealth 含读数字段；契约测试同行。
- `tests/contract/kernelHealth.test.ts`（既有文件扩展）：分区 absent/degraded 两态。

## 6. 门禁影响汇总

| 门禁 | 影响 | 处置 |
| ---- | ---- | ---- |
| `api:check` | 无新增顶层导出 | 全走内核内部与子路径；golden 不动 |
| `plan:check` | 5 个新判据 id + ROADMAP §3 五行 + §5 映射 | 实现同 commit 落 GATES；open ⇒ 至少一条不过的对账纪律保持 |
| `m4-source-lines` | 预估净增 ~1.6–2.2 K 行 | §10 决策日志带预算理由（不以删功能换数字） |
| `doc:check` | 新测试文件改变计数 | README 计数随实现 commit 刷新 |
| `style:check` / `boundary:check` / `arch:check` | 新代码类方法化、contracts 叶子 | 设计已按约定落位 |
| `wiring:check` / `prepack` | 无新子路径导出承诺 | 不动 `package.json#exports` |

## 7. 实施顺序与提交切分

1. **M60**（核心，1 commit：契约+实现+接线+测试+GATES+ROADMAP 行）；
2. **M61**（可与 M60 并行，1 commit）；
3. **M62**（依赖 M60/M61，1 commit，含冷索引裁决回填）；
4. **M63**（依赖 M62 基线，1 commit）；
5. **M64**（独立，1 commit）；
6. 每项提交前 `npm run verify` 全绿并看完整尾部输出；翻状态同 commit 带判据证据。

## 8. 明确不做

- 不做注入面 CapFlow enforce（v1 只留证 + 守卫丢弃；升级路径锚点已留，另立候选裁决）。
- 不做向量持久化 / ANN 索引（进程内暴力余弦已够会话历史规模；外部向量库经 `RetrievalPort` 第三方接入）。
- 不做策略自由旋钮面板（只暴露实测过的档位）。
- 不动 vendored 消费方与 `package.json#exports` 承诺闭包。
