import type { ToolEffectClass } from './contextTaint/toolEffectClass.ts';

/**
 * 校准的效果类（与 CTA 效果类同源；READ_ONLY 也进校准——只读工具同样可能被策略要求审批）。
 *
 * 阶段4-d-6-b 真源迁 contracts；旧 `calibrationSnapshot.ts` 仅薄重导出。
 */
export type CalibrationEffectClass = ToolEffectClass;
