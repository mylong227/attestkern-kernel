import type { RuntimeFlagsPort } from '../../../contracts/ports/runtime/runtimeFlagsPort.ts';
import type { TurnDiffTrackerPort } from '../../../contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { ToolResourceGatePort } from '../../../contracts/ports/runtime/toolResourceGatePort.ts';
import type { CalibrationFeed } from '../../../contracts/ports/security/calibrationFeed.ts';
import type { DelegationChainPort } from '../../../contracts/ports/runtime/delegation/delegationChainPort.ts';
import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import type { NativeToolRunner } from '../../../contracts/ports/native/nativeToolRunner.ts';
import type { PathSuggestionPort } from '../../../contracts/ports/tool/pathSuggestionPort.ts';
import type { ToolCapflowDeps } from './toolCapflowDeps.ts';

/** 执行工具批次所需的调度、门禁与运行端口。 */
export interface ToolBatchDeps {
  /** 工具端口（列举 + 执行）。 */
  readonly tools: ToolPort;
  readonly turnDiff?: TurnDiffTrackerPort | undefined;
  /**
   * 工具调用看门狗毫秒（M19，默认 600000）：单次 JS 工具执行超过该墙钟未返回即放弃等待，
   * 补一条「看门狗超时」失败结果（挂死工具不再冻结整回合）。0 = 关闭。
   */
  readonly toolCallTimeoutMs: number | undefined;
  /**
   * 工具级资源域闸（2026-10-28，BLOCKERS §5，可选）：跨会话互斥浏览器等宿主资源。
   * 运行时装配应传入 `runtime.toolResourceGate`（进程级单例，全会话共享锁表）；
   * 缺省由 StepToolExecutor 自建——锁表退化为会话内有效，仅测试/嵌入方形态。
   */
  readonly toolResourceGate: ToolResourceGatePort | undefined;
  /**
   * 核心运维旋钮的启动期快照（阶段 1 / M1，可选）：由 `AgentStepAssembler` 从
   * `runtime.flags` 注入，供 `StepToolExecutor` / `StepContextBuilder` 共享。
   * 缺省时消费者回退到 `RuntimeFlags.resolve(undefined)`，保持直接构造 deps 的测试夹具零破坏。
   */
  readonly flags: RuntimeFlagsPort | undefined;
  /** 原生后端（FFI #66）：非空时工具执行路由到 Rust 内核 in-process；内核不可用由 createRuntime 置空以回退 JS。 */
  readonly native: NativeToolRunner | undefined;
  /** 失败自纠建议器（R32，可选）：ENOENT 族失败文案注入工作区近似路径候选（JS/native 统一）。 */
  readonly failureAdvisor: PathSuggestionPort | undefined;
  /**
   * 校准自主性观测口（M45，可选）：审批拒绝与执行结果都上报为校准单元
   * （parse-error / 委托拒绝 / 取消等结构性路径不上报）。缺省 undefined ⇒ 零开销跳过。
   */
  readonly calibration: CalibrationFeed | undefined;
  /**
   * 委托链复核端口（阶段4-d-6-b，ADR-007）：工具层委托门只认本端口。
   * 由组合根装配；携带委托令牌而缺注入时 fail-closed（NOT_CONFIGURED）。
   */
  readonly delegationChain: DelegationChainPort | undefined;
  readonly access: ToolCapflowDeps;
}
