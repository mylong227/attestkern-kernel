import { z } from 'zod';
import { ConfigPolicyDefaults } from '../../core/api/policy.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

// 仅 SDK 可设置。
const schema = z.strictObject({
  // 仅显式 true 启用原生工具后端。
  native: z.boolean().optional(),
  // 普通工具默认内联 16 KiB、预览 2 KiB。显式 0 保留原语义。
  spillMaxInlineBytes: z.number().int().nonnegative().default(16 * 1024),
  spillPreviewBytes: z.number().int().min(0).max(ConfigPolicyDefaults.maxToolChars).default(2 * 1024),
  // 回合变更记录默认开启，只有显式 false 时跳过追踪器与钩子。
  turnDiff: z.boolean().default(true),
  // 0 关闭超时，其余必须在 Node 定时器可表示的毫秒范围内。
  toolCallTimeoutMs: z.number().int().min(0).max(2_147_483_647).default(ConfigPolicyDefaults.toolCallTimeoutMs),
});

export const toolExecutionSlice = new ConfigSlice('toolExecution', 'tools', schema, [], []);
