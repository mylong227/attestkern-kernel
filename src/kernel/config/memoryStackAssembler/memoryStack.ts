import type { LongTermMemoryPort } from '../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { ScratchpadPort } from '../../../contracts/ports/memory/scratchpad/scratchpadPort.ts';
import { MemoryExtractor } from "../../adapters/memory/memoryExtractor.ts";
import type { RepoMapContextEngine } from "../../context/repoMap/repoMapContextEngine.ts";

/**
 * 长期记忆栈切片：直接并入 `ResolvedConfig` 的字段子集。
 * 下游（工具、蒸馏器）共用同一实例，保证单一状态源。
 */
export interface MemoryStack {
  /** 长期记忆端口（文件落盘，可选 AES-256-GCM 逐行加密）。 */
  readonly longTermMemory: LongTermMemoryPort;
  /** 回合末蒸馏器（#S28，可选）：模型存在且未关自动沉淀时构造，否则 undefined。 */
  readonly memoryExtractor: MemoryExtractor | undefined;
  /**
   * repo-map 上下文引擎（P2.2 单例收敛）：组合根唯一构造点，经 `ResolvedConfig`
   * 注入 `StepRunnerDeps`；进程内 TTL 缓存状态随实例走组合根生命周期。
   */
  readonly repoMapContext: RepoMapContextEngine;
  /** 跨重置便签（T3.4）：组合根构造，上下文重置后读回交接物恢复任务。 */
  readonly scratchpad: ScratchpadPort;
}
