import { z } from 'zod';
import { ConfigSlice } from '../schema/configSlice.ts';

// 宿主入口默认开启这两项。直接构建运行时允许缺省，不能在切片中强制改写。
const schema = z.strictObject({
  auditRecords: z.boolean().optional(),
  effectJournal: z.boolean().optional(),
});

export const auditPolicySlice = new ConfigSlice('auditPolicy', 'audit-receipts', schema, [], []);
