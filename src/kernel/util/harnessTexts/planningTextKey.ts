import type { HarnessTextsData } from "../harnessTexts.ts";

/** 规划判定原因文案键（不含多行的 directive 模板）。 */
export type PlanningTextKey = Exclude<keyof HarnessTextsData['planning'], 'directive'>;
