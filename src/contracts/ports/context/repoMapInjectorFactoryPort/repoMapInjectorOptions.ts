import type { RepoMapContextEnginePort } from "../repoMapContextEnginePort.ts";
import type { BudgetDegradeSignal } from '../../model/budgetDegrade/budgetDegradeSignal.ts';
import type { EmbeddingPort } from '../../model/embedding/embeddingPort.ts';

/** repo-map 注入器装配项。 */
export interface RepoMapInjectorOptions {
  /** 工作区根（缺省不注入）。 */
  readonly workspaceRoot?: string | undefined;
  /** 是否启用（缺省 true；显式 false 关闭）。 */
  readonly enabled?: boolean | undefined;
  /** repo-map 上下文引擎（组合根注入的单例）。 */
  readonly engine: RepoMapContextEnginePort;
  /** 语义嵌入端口（可选）：非空走「BM25 ∪ 语义 RRF」混合路径。 */
  readonly embedding?: EmbeddingPort | undefined;
  /** 预算降档信号（可选）：软阈值越过后强制纯 BM25 + 收缩大纲。 */
  readonly budgetDegrade?: BudgetDegradeSignal | undefined;
}
