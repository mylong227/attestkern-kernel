import { z } from 'zod';
import { ConfigSlice } from '../schema/configSlice.ts';
import { MemoryExtractor } from '../../context/install/memory.ts';

// 只有显式开启并提供模型时才固化记忆。每回合的上限和独立使用提取器时一致。
const schema = z.strictObject({
  memoryConsolidate: z.boolean().default(false),
  memoryConsolidateMaxFacts: z.number().int().nonnegative().default(MemoryExtractor.DEFAULT_MAX_FACTS_PER_TURN),
});

export const memoryConsolidationSlice = new ConfigSlice('memoryConsolidation', 'context-memory', schema, [], []);
