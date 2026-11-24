# 决策记录：体积目标退役与保留能力边界（2026-11-24）

## 背景

`docs/CONVERGENCE.md` §4 留有 90 天体量目标：`src.lines ≤90,000`、`src.files ≤350`、
`pkg.subpaths ≤10`、`config.envNames ≤30`、`config.fields ≤60`、`reach ≤2,000`。
收尾阶段要求“该删的就删”，因此先做一次可删性审计。

## 审计结论

1. **没有零消费的配置字段**：`OmniHarnessConfig` + `ResolvedConfig` 去重后 124 个唯一字段，
   逐个检索 `src` 均有消费点（无 `ZERO` 命中）。
2. **没有未分类的不可达文件**：1,245 个源码文件全部由 `offpath-policy.json` 分类为
   可选适配器 / 离线评测 / 协议 / 类型 / 公开入口；未分类即 `offpath:check` 红。
3. **可选栈合计 41,872 行**：

   | 可选栈 | 行数 |
   | --- | --- |
   | protocols | 11,635 |
   | receipts | 8,032 |
   | plugin | 4,533 |
   | evolution | 4,454 |
   | autonomy | 2,803 |
   | eval | 2,605 |
   | media | 2,496 |
   | maintenance / workbench / capability / governance / transport / asset | 5,314 |

   168,744 − 41,872 = **126,872**，仍比 90,000 高 **36,872 行**。
4. 要达到 90k，必须继续删 `kernel/adapters`（44,401 行）或 `core` / `context` 里的
   核心能力；`src.files ≤350` 要删 895 个文件。这不是删死代码，是删产品。

## 决策

**保留能力，退役体量目标。**

- 90 天体量目标不再作为验收项；`docs/CONVERGENCE.md` §4 改为“收敛边界”。
- 体积只受 `npm run drift:check` 的“只降不升”预算约束；任何新增都必须先合并旧项。
- 已达成并保留的硬约束：`verify.gates` 6（≤8）、`core.turnRunnerOptions` 6、
  `tests.sourceText` 0、`envSites` 1、`bareReads` 0。
- `config.fields` 由 140 去重到 124（同一字段不再在 base + resolved 两处声明）；
  继续到 60 需要删 64 个设置项，属产品功能取舍，不在本轮执行。
- `pkg.subpaths` 保留 18 条（应用消费 8 条 + 外部承诺的 curated 入口）；≤10 需要删除
  8 个公开入口，属破坏性 API 变更，不在本轮执行。

## 后果

- 不再有“未完成的体量目标”；剩余差距是产品选择，不是代码欠账。
- 若未来决定缩容或拆包（`@omniharness/kernel-optional-*`），按本记录的删除清单重新评估；
  拆包是唯一“保留能力又降主包体积”的路径。
