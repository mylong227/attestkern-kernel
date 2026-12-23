import { z } from 'zod';
import { ENV } from '../../../contracts/ports/config/envName.ts';
import { DEFAULT_RUNTIME_POLICY } from '../../core/runtimeFlags.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

// 旧环境入口先按各键语义转换，切片只接受已归一的整数。0 对时限表示显式关闭。
const count = z.number().nonnegative().refine(Number.isInteger);
const runtimePolicySchema = z.strictObject({
  loopGuardEnabled: z.boolean().default(DEFAULT_RUNTIME_POLICY.loopGuardEnabled),
  loopMaxMs: count.default(DEFAULT_RUNTIME_POLICY.loopMaxMs),
  loopSoftMs: count.default(DEFAULT_RUNTIME_POLICY.loopSoftMs),
  skillBudgetChars: count.default(DEFAULT_RUNTIME_POLICY.skillBudgetChars),
  maxOutputTokens: count.optional(),
  turnTokenBudget: count.default(DEFAULT_RUNTIME_POLICY.turnTokenBudget),
  softTokenBudget: count.optional(),
  contextWindow: count.optional(),
});

export const runtimePolicySlice = new ConfigSlice(
  'runtimePolicy',
  'runtime-core',
  runtimePolicySchema,
  [
    ENV.loopguard, ENV.loopMaxMs, ENV.loopSoftMs, ENV.skillBudgetChars,
    ENV.maxOutputTokens, ENV.turnTokenBudget, ENV.turnSoftTokenBudget, ENV.contextWindow,
  ],
  [],
);
