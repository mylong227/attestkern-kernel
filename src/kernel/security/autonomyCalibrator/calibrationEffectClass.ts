import type { ToolEffectClass } from '../../../contracts/ports/security/contextTaint/toolEffectClass.ts';

/** 校准的效果类（与 CTA 效果类同源；READ_ONLY 也进校准——只读工具同样可能被策略要求审批）。 */
export type CalibrationEffectClass = ToolEffectClass;
