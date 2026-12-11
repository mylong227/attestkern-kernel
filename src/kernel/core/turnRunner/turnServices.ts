import type { LongTermMemoryPort } from '../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { MemoryExtractorPort } from '../../../contracts/ports/memory/memoryExtractor/memoryExtractorPort.ts';
import type { WorkflowMemoryPort } from '../../../contracts/ports/memory/workflowMemory/workflowMemoryPort.ts';
import type { CheckpointManagerPort } from '../../../contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { TurnDiffTrackerPort } from '../../../contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { EventPersister } from "../loop/eventPersister.ts";

/** 本回合可用的协作对象（持久化 / 变更 / 检查点 / 记忆）。 */
export interface TurnServices {
  /** 增量持久化器（V2，可选）：每步 write-behind 落盘，回合末强 flush。 */
  readonly persister?: EventPersister | undefined;
  /** 回合级变更追踪器（#M5，可选）：回合结束时产出 unified diff 并广播。 */
  readonly turnDiff?: TurnDiffTrackerPort | undefined;
  /** 自动检查点（LR-06，可选）：每 20 步落一次事件检查点；失败只告警。 */
  readonly autoCheckpoints?: CheckpointManagerPort | undefined;
  /** 长期记忆端口（#S28，可选）：回合末蒸馏沉淀的目的地。 */
  readonly longTerm?: LongTermMemoryPort | undefined;
  /** 长期记忆蒸馏器（#S28，可选）：回合末把自上次以来的事件蒸馏为持久事实。 */
  readonly extractor?: MemoryExtractorPort | undefined;
  /** Workflow Memory（P4，可选）：成功回合自动沉淀、下一回合按任务召回参考。 */
  readonly workflowMemory?: WorkflowMemoryPort | undefined;
}
