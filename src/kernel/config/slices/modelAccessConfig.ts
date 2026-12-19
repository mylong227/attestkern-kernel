import type { z } from 'zod';

import type { modelAccessSchema } from './modelAccessSlice.ts';

/** 由切片 schema 推导的已解析类型（不手写第二份接口）。 */
export type ModelAccessConfig = z.infer<typeof modelAccessSchema>;
