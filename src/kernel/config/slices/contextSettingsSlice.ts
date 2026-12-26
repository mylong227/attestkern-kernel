import { z } from 'zod';
import { ENV } from '../../../contracts/ports/config/envName.ts';
import { contextPolicySchema } from '../contextPolicyConfigValidator.ts';
import { retrievalContextSchema } from '../retrievalContextConfigValidator.ts';
import { semanticRecallSchema } from '../semanticRecallConfigValidator.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

// 压缩上限允许 0。保留未指定状态，由装配器根据上下文窗口、存储和计数环境决定实际策略。
const schema = z.strictObject({
  compactionMaxTokens: z.number().int().nonnegative().optional(),
  compactionKeepRecent: z.number().int().nonnegative().optional(),
  compactionDeterministicShrink: z.boolean().optional(),
  nativeTokenAccounting: z.boolean().optional(),
  contextPolicy: contextPolicySchema.optional(),
  retrievalContext: retrievalContextSchema.optional(),
  semanticRecall: semanticRecallSchema.optional(),
  longTermMemoryScope: z.string().trim().min(1).optional(),
  longTermMemoryGovernance: z.boolean().optional(),
  longTermMemoryEncryption: z.boolean().optional(),
  memoryIncludeToolOutput: z.boolean().optional(),
});

export const contextSettingsSlice = new ConfigSlice(
  'contextSettings', 'context-memory', schema, [ENV.semanticRecall],
  ['retrievalContext', 'semanticRecall', 'contextPolicy'], 'config.',
);
