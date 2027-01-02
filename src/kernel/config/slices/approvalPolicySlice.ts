import { z } from 'zod';
import { ConfigSlice } from '../schema/configSlice.ts';

// 即使未启用缓存，容量也必须为正。仅未指定暂停策略时才读取启动环境中的开关。
const schema = z.strictObject({
  planMode: z.boolean().optional(),
  approvalCache: z.boolean().optional(),
  approvalCacheMaxEntries: z.number().int().positive().optional(),
  approvalSuspend: z.boolean().optional(),
  // 挂起审批的恢复有效期（SA-02）：挂起项携带 expiresAtMs，逾期恢复入口拒绝。
  // 缺省 24h（门禁常量）；<=0 不设有效期。人处理审批的合理窗口，属运维可调项。
  approvalResumeTtlMs: z.number().int().optional(),
});

export const approvalPolicySlice = new ConfigSlice('approvalPolicy', 'policy-safety', schema, [], []);
