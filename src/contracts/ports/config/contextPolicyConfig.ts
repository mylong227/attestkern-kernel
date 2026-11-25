/**
 * 上下文工程策略段（M63）——`omniharness.json` / `OmniHarnessConfig.contextPolicy`。
 *
 * 定位：**组合编排的声明式面**，不是自由旋钮面板。压缩/外溢/裁剪/检索注入/记忆蒸馏
 * 各轴已有自己的配置键（`compactionMaxTokens` / `spiller` / `OMNI_CONTEXT_SHAPERS` /
 * `retrievalContext` / `memoryConsolidate`）；本段只补缺的**降档阶梯**——软预算越档
 * （`BudgetDegradeSignal.shouldDegrade`）时各轴的**逐级收紧**由一处声明，不再散落在
 * 各消费点的隐式代码路径里：
 *
 * | 阶梯 | 轴 | 触发 | 落点 |
 * | ---- | -- | ---- | ---- |
 * | 第 1 级（恒开） | 检索注入 + repo-map | 降档即生效 | M60 供给减半 + repo-map `payloadShape: 'degrade'`（既有行为） |
 * | 第 2 级（缺省关） | 裁剪（shapers） | `degradeLadder.shapersAggressive` | `ContextShapers.apply` aggressive 档（旧轮剪枝随降档启用） |
 * | 第 3 级（缺省关） | 压缩（compactor） | `degradeLadder.compactionForce` | `ContextCompactor.compact` 强制压缩随降档启用 |
 *
 * **缺省 = 当前行为的显式快照**（两级全 false ⇒ 与策略化前字节级一致，等价判据钉住）。
 * 出厂值在 `defaults/kernel/context-policy.json`；严格校验见 `config/contextPolicyConfigValidator`。
 */
export interface ContextPolicyConfig {
  /** 降档阶梯（缺省全关 = 当前行为快照）。 */
  readonly degradeLadder?: DegradeLadderConfig | undefined;
  /**
   * 缓存守卫（M65，可选）：prompt cache 命中率门限联动——跌破门限时经
   * `CacheHitRateWatch` 既有纪律（只告警不阻断）活告警。缺省无门限 = off。
   */
  readonly cacheGuard?: CacheGuardConfig | undefined;
}
import type { CacheGuardConfig } from "./contextPolicyConfig/cacheGuardConfig.ts";
export type { CacheGuardConfig } from "./contextPolicyConfig/cacheGuardConfig.ts";
export type { DegradeLadderConfig } from "./contextPolicyConfig/degradeLadderConfig.ts";

import type { DegradeLadderConfig } from "./contextPolicyConfig/degradeLadderConfig.ts";
