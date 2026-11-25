
/** 观测回调（缺省写共享 logger；判据注入采集器）。 */
export type SkillSourceObserver = (event: string, fields: Record<string, unknown>) => void;
