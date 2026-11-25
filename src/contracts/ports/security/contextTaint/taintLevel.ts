
/**
 * 上下文污点隔离（Context Taint Isolation，CTA）契约。
 *
 * 对齐 IETF WIMSE `draft-durga-wimse-ctx-isolation-00` 的**可执行子集**：
 * 记录「触发本次控制面调用的数据面上下文污点级 + 工具效果类」，
 * 对 `STATE_MUTATING` / `PRIVILEGED_ACTUATE` 的调用要求 step-up 回执。
 *
 * 诚实边界：污点级来自本仓可观测的来源分类（工具输出来源），不是对模型内部推理的
 * 数据流分析；`UNTRUSTED_INGESTED` 表示「本 context epoch 摄入过不可信来源」，不表示
 * 「模型一定被注入」。回执只证明「某个审批者批准了这次具体请求」，不证明数据本身可信。
 */

/** 污点格（单调不降；`reset` 开新 epoch 才回到 TRUSTED_ONLY）。 */
export type TaintLevel =
  | 'TRUSTED_ONLY'
  | 'MIXED_TAINT'
  | 'UNTRUSTED_INGESTED'
  | 'QUARANTINED';
