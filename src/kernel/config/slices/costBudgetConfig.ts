import type { z } from 'zod';

import type { costBudgetSchema } from './costBudgetSlice.ts';

/** 成本预算切片解析结果（类型由 schema 推导，不手写第二份接口）。 */
export type CostBudgetConfig = z.infer<typeof costBudgetSchema>;
