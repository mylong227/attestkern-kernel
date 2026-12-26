import { z } from 'zod';
import { ConfigSlice } from '../schema/configSlice.ts';

// 即使未启用缓存，容量也必须为正。仅未指定暂停策略时才读取启动环境中的开关。
const schema = z.strictObject({
  planMode: z.boolean().optional(),
  approvalCache: z.boolean().optional(),
  approvalCacheMaxEntries: z.number().int().positive().optional(),
  approvalSuspend: z.boolean().optional(),
});

export const approvalPolicySlice = new ConfigSlice('approvalPolicy', 'policy-safety', schema, [], []);
