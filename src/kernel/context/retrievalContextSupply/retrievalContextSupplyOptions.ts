import type { QueryRewriterPort } from "../../../contracts/ports/context/queryRewriterPort.ts";
import type { RerankPort } from "../../../contracts/ports/context/rerankPort.ts";
import type { RetrievalContextPolicy } from "../../../contracts/ports/context/retrievalContextPort.ts";
import type { BudgetDegradeSignal } from '../../../contracts/ports/model/budgetDegrade/budgetDegradeSignal.ts';
import type { RetrievalPort } from '../../../contracts/ports/retrieval/retrievalPort.ts';
import type { ContentTrustTier } from "../../../contracts/ports/security/trustTier.ts";
import type { RetrievalSupplyReport } from "./retrievalSupplyReport.ts";

/** 供给器装配项。 */
export interface RetrievalContextSupplyOptions {
  /** 检索后端（组合根注入的 `RetrievalPort` 单例，与 `memory_search` 共用索引）。 */
  readonly retrieval: RetrievalPort;
  /** 可选附加检索路（语义/文件/外部混合源）；多路经同一 RRF 融合后精排与预算裁剪。 */
  readonly additionalRetrievals?: readonly RetrievalPort[] | undefined;
  /** 供给策略（校验器解析后的运行时形状）。 */
  readonly policy: RetrievalContextPolicy;
  /** token 估算访问器（与压缩器共享同一 TokenEstimator 实例，消并行缓存栈）。 */
  readonly estimatorOf: (text: string) => number;
  /** 预算降档信号（可选）：越软阈值时 maxSnippets 减半。 */
  readonly budgetDegrade?: BudgetDegradeSignal | undefined;
  /**
   * 查询改写器（M66，可选）：检索前把多轮查询重写为自足查询（语义级）；
   * 缺省 undefined = 不改写（off）。失败回退由端口实现保证（fail-closed）。
   */
  readonly rewriter?: QueryRewriterPort | undefined;
  /**
   * 检索精排器（M67，可选）：守卫后候选语义精排再进预算裁剪；缺省 undefined = 不精排
   * （off）。失败回退原序由端口实现保证；预算降档时调用方语义 = 跳过精排（M63 联动）。
   */
  readonly reranker?: RerankPort | undefined;
  /**
   * 注入守卫弱证据阈值覆盖（可选，M40/工具面同款口径）：缺省用 `ToolOutputTrust` 内置
   * `memory` 档基线（=1）。装配层透传 `config.promptInjectionGuardThresholds`，
   * 保证「供给面」与「工具输出面」的弱证据灵敏度不漂移。
   */
  readonly thresholds?: Readonly<Partial<Record<ContentTrustTier, number>>> | undefined;
  /**
   * 审计出口（可选）：本步发生了可审计事件（有注入 / 有丢弃 / 有预算跳过）时回调一次；
   * 装配层接到 `recorder.system(encodeReport(report))`。off / 空转不回调（不写噪声事件）。
   * 回调失败 fail-soft（记日志，不连累已产出的片段）。
   */
  readonly audit?: ((report: RetrievalSupplyReport) => void) | undefined;
}
