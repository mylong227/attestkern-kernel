import type { GraphNodeUpdate } from "./graphNodeUpdate.ts";
import type { WorkflowStep } from '../../../contracts/ports/autonomy/workflowStep.ts';
import type { WorkflowStepBinding } from '../../../contracts/ports/autonomy/workflowStepBinding.ts';

/**
 * @beta
 * WorkflowRunner 选项。
 */
export interface WorkflowRunnerOptions {
  /** 仅隔离运行使用，宿主负责验收应用补丁后的父树。 */
  readonly verifyIntegration?: import('../workflowIsolatedRun/workflowIsolatedRunOptions.ts').WorkflowIsolatedRunOptions['verifyIntegration'];
  /** 宿主绑定的验证额度归属。独立工作流按本次运行号共享。 */
  readonly verificationSessionId?: string;
  readonly observeTools?: (names: readonly string[]) => void;
  /** Bind an existing host workspace once per step/run; default execution is unchanged. */
  readonly bindStep?: ((step: WorkflowStep, runId: string) => WorkflowStepBinding) | undefined;
  /** 同层最大并发步数（须为 ≥1 的整数；非法即抛 {@link WorkflowSpecError}）。 */
  readonly maxConcurrency?: number | undefined;
  /** 节点状态变更回调（可选，供实时进度推送）。 */
  readonly onNodeUpdate?: ((update: GraphNodeUpdate) => void) | undefined;
  /**
   * 父会话取消信号（可选）：置位后不再启动新步骤，并把在飞步骤的模型请求一并中止
   * （子代 runtime 的模型端口按此信号协作式取消）。缺省 undefined＝不传播取消。
   */
  readonly signal?: AbortSignal | undefined;
  /**
   * 是否把运行状态落盘（默认 **false**＝库级零行为）。
   *
   * 口径与 `selfVerify` / `decisionEngine` 一致：**库级默认不产生副作用**（单测/嵌入方零写盘），
   * **生产入口**（`run_workflow` 工具）显式开启。开启后每次运行写
   * `<workspace>/.attestkern/graph-runs/<runId>.jsonl`，并因此获得 `resume()` 能力。
   */
  readonly persist?: boolean | undefined;
  /** 本次运行的 id（缺省自动生成；显式给出时须符合 `[A-Za-z0-9_-]{1,80}`）。 */
  readonly runId?: string | undefined;
  /**
   * 同层启动顺序：`critical-path`（缺省，底位级降序，长链优先）或 `spec`（保持声明顺序）。
   * 只影响“并发槽位先给谁”，不改依赖/失败传播/并发上限。
   */
  readonly priority?: 'critical-path' | 'spec' | undefined;
  /**
   * 调度形态：`ready`（缺省，去掉层屏障，依赖一就绪就启动；仅对**全只读**工作流生效）
   * 或 `levels`（旧行为，逐层屏障）。写类工作流始终走 `levels`，保持共享工作区的写安全。
   */
  readonly scheduling?: 'ready' | 'levels' | undefined;
}
