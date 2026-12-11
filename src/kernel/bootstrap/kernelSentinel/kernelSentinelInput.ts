import type { ContextCacheReadout } from "../../../contracts/ports/composition/contextCacheReadout.ts";
import type { ToolResultBudgetReadout } from "../../../contracts/ports/composition/toolResultBudgetReadout.ts";
import type { AttestKernel } from "../attestKernel.ts";

/** 哨兵构造输入：从 AttestKernel 摘取的只读探测面（全部可选——分区按在位性报 absent）。 */
export interface KernelSentinelInput {
  readonly kernel: AttestKernel;
  /** 预算快照注入缝（M57 回合信封装配后提供；缺省只报配置面）。 */
  readonly budgetSnapshot?: { readonly spentUsd: number | undefined; readonly remainingUsd: number | undefined; readonly exceeded: boolean | undefined } | undefined;
  /** 上下文缓存读数注入缝（M64；缺省 context 分区不呈现缓存读数——absent）。 */
  readonly cacheReadout?: (() => ContextCacheReadout | undefined) | undefined;
  /** 工具结果预算读数注入缝（M94；缺省 context 分区不呈现预算读数——absent）。 */
  readonly budgetReadout?: (() => ToolResultBudgetReadout | undefined) | undefined;
}
