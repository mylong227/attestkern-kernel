import type { DecisionEngine } from '../../../../../contracts/ports/decision/decisionEngine/decisionEngine.ts';
import type { DecisionTracePort } from '../../../../../contracts/ports/decision/decisionTrace/decisionTracePort.ts';
import type { VerdictObserver } from '../verdictTypes/verdictObserver.ts';

/** verdict 采集装配项（全部由组合根经自验证装饰器透传）。 */
export interface VerdictTracerWiring {
  /** 决策引擎（Laya）：跑测试前做一次 noul 预判。undefined 表示不接。 */
  readonly predictor?: DecisionEngine | undefined;
  /** verdict 观测回调（shadow 档记录一致性，不阻断主流程）。 */
  readonly observer?: VerdictObserver | undefined;
  /** 决策引擎生效模式：shadow（仅观测）/ enforce（回灌预判）。undefined 表示不接 verdict。 */
  readonly mode?: 'shadow' | 'enforce' | undefined;
  /** 决策 trace 落盘端口（配对样本）。undefined 表示不落盘。 */
  readonly trace?: DecisionTracePort | undefined;
  /** 可注入时钟（缺省 Date.now）。 */
  readonly now: () => number;
}
