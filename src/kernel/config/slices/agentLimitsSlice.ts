import { z } from 'zod';
import { ConfigSlice } from '../schema/configSlice.ts';
import { DEFAULT_GOAL_MAX_ITERATIONS } from '../../autonomy/install/goal.ts';
import { DEFAULT_MAX_CONCURRENCY, DEFAULT_MAX_DEPTH, DEFAULT_SUBAGENT_MAX_STEPS } from '../../subagent/install/limits.ts';

// 子任务深度和步数允许显式为 0。并发与目标轮数必须为正，避免任务永远无法开始。
const schema = z.strictObject({
  subagentMaxDepth: z.number().int().nonnegative().default(DEFAULT_MAX_DEPTH),
  subagentConcurrency: z.number().int().positive().default(DEFAULT_MAX_CONCURRENCY),
  subagentMaxSteps: z.number().int().nonnegative().default(DEFAULT_SUBAGENT_MAX_STEPS),
  goalMaxIterations: z.number().int().positive().default(DEFAULT_GOAL_MAX_ITERATIONS),
});

export const agentLimitsSlice = new ConfigSlice('agentLimits', 'extensions-autonomy', schema, [], []);
