import type { RepoMapContextEnginePort } from '../../../contracts/ports/context/repoMapContextEnginePort.ts';
import type { SupervisorPort } from '../../../contracts/ports/runtime/supervisor/supervisorPort.ts';
import type { TurnDiffTrackerPort } from '../../../contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { ToolHookRunnerPort } from '../../../contracts/ports/tool/toolHookRunnerPort.ts';

/** 工具结果写入后的钩子、变更追踪和索引失效。 */
export interface ToolResultRecorderDeps {
  /** 工具钩子运行器（可选）：pre/post 拦截与审计。 */
  readonly hooks: ToolHookRunnerPort | undefined;
  /** 航天级监督内核（I-P0-3，可选）：工具执行成败上报此端口，驱动健康监控与 Safe mode 分级降级。 */
  readonly supervisor: SupervisorPort | undefined;
  /**
   * repo-map 上下文引擎（P2.2 单例收敛）：组合根（memoryStackAssembler）构造、
   * 经 `ResolvedConfig` 注入；TTL 缓存状态随实例生命周期，不再有模块级单例。
   */
  readonly repoMapContext: RepoMapContextEnginePort;
  /** 工具写入后按工作区根使代码图缓存失效。 */
  readonly workspaceRoot: string | undefined;
  /**
   * 回合级变更追踪（可选）：成功 `rollback` 后必须失效——回滚已还原工作区，
   * 旧快照继续驱动 `turn_diff`/完成闸门的 changedCount 会与磁盘事实相反。
   */
  readonly turnDiff: TurnDiffTrackerPort | undefined;
}
