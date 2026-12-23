
/**
 * 进化信号种类。
 *
 * - `failure`：生产运行中的摩擦（验证失败 / 约束触发），喂失败模式挖掘器（防再犯方向）；
 * - `success`：生产运行中的有效技能组合，喂相变固化器（组合密度方向）。
 */
export { EVOLUTION_SIGNAL_KINDS } from './signalSource/evolutionSignalKind.ts';
export type { EvolutionSignalKind } from "./signalSource/evolutionSignalKind.ts";

export type { EvolutionSignal } from "./signalSource/evolutionSignal.ts";
export type { EvolutionSignalSourcePort } from "./signalSource/evolutionSignalSourcePort.ts";
