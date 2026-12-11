import type { VerdictObservation } from './verdictObservation.ts';

/** 可选的 verdict 观测回调（缺省无操作；组合根可注入 telemetry 落盘）。 */
export type VerdictObserver = (observation: VerdictObservation) => void;
