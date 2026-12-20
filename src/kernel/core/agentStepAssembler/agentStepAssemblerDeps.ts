import type { AttestRuntime } from "../../../contracts/ports/composition/attestRuntime.ts";
import type { CheckpointManagerPort } from '../../../contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { CapFlowPort } from '../../../contracts/ports/security/capflow/capFlowPort.ts';
import type { TokenEstimatorCalibrator } from "../../../foundation/tokenEstimatorCalibrator.ts";
import type { CalibrationUnitsJournalPort } from "../../../contracts/ports/receipts/calibrationUnits/calibrationUnitsJournalPort.ts";
import type { LongHorizonCoordinator } from "../longHorizonCoordinator.ts";
import type { SteeringQueue } from "../steering/steeringQueue.ts";

/** 装配依赖束（Agent 侧协作者单例；`this.*` 的显式形态）。 */
export interface AgentStepAssemblerDeps {
  /** 运行时组合根（全部端口与 ResolvedConfig）。 */
  readonly runtime: AttestRuntime;
  /** 能力数据流防火墙（M59；off/未配置为 undefined）。 */
  readonly capflowAssessor: CapFlowPort | undefined;
  /** 继承指令信道原文（M106，可选）：委托边显式携带的父代 task；根会话恒 undefined。 */
  readonly capflowInheritedTask?: string | undefined;
  /** token 估算校准器（CTX-02，会话级单例）。 */
  readonly calibration: TokenEstimatorCalibrator;
  /** 校准单元 sidecar 增量状态（M47，会话级单例）。 */
  readonly calibrationUnitsJournal: CalibrationUnitsJournalPort | undefined;
  /** repo-map 注入开关（env ATTESTKERN_REPO_MAP=0 由装配层置 false）。 */
  readonly repoMapEnabled: boolean;
  /** reviewer 阻断开关（VER-06；ATTESTKERN_REVIEW_BLOCK=1）。 */
  readonly reviewBlock: boolean;
  /** 自动检查点管理器（LR-06；每 20 步落一次事件检查点）。 */
  readonly autoCheckpoints: CheckpointManagerPort;
  /** 长时程协议协调器（完成闸门外层检查清单）。 */
  readonly longHorizon: LongHorizonCoordinator;
  /** 插话队列（TurnRunner 的 take 回调）。 */
  readonly steering: SteeringQueue;
}
