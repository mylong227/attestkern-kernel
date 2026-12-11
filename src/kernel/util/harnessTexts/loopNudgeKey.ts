import type { HarnessTextsData } from './harnessTextsData.ts';

/** 循环纠偏文案键（与 LoopViolationKind 同名）。 */
export type LoopNudgeKey = keyof HarnessTextsData['loopNudges'];
