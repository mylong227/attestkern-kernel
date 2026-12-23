import { z } from 'zod';
import { ConfigPolicyDefaults } from '../../core/configPolicyDefaults.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

// 0 显式关闭，其余必须在 Node 定时器可表示的毫秒范围内。仅 SDK 可设置。
const schema = z.strictObject({
  toolCallTimeoutMs: z.number().int().min(0).max(2_147_483_647).default(ConfigPolicyDefaults.toolCallTimeoutMs),
});

export const toolExecutionSlice = new ConfigSlice('toolExecution', 'tools', schema, [], []);
