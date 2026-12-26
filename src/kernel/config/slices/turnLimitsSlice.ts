import { z } from 'zod';
import { ENV } from '../../../contracts/ports/config/envName.ts';
import { ConfigPolicyDefaults } from '../../core/api/policy.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

// 步数为 0 时不限步数。SDK 的回合预算为 0 时仍允许采用运行策略中的环境预算。
const schema = z.strictObject({
  maxSteps: z.number().int().nonnegative().default(ConfigPolicyDefaults.maxSteps),
  turnTokenBudget: z.number().int().nonnegative().optional(),
});

export const turnLimitsSlice = new ConfigSlice(
  'turnLimits', 'runtime-core', schema, [ENV.maxSteps], ['maxSteps'], 'config.',
);
