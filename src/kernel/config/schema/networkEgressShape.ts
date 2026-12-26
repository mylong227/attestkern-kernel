import { z } from 'zod';

// 适配器与启动层共用端口和超时约束。可注入的回调仅由 SDK 入口声明。
const port = z.int().min(1).max(65535);
export const NETWORK_EGRESS_SHAPE = z.object({
  allowedHosts: z.array(z.string()).readonly(),
  allowedPorts: z.array(port).readonly().optional(),
  mode: z.enum(['guard', 'proxy', 'blocked']).optional(),
  proxyPort: port.optional(),
  blockPrivateRanges: z.boolean().exactOptional(),
  idleTimeoutMs: z.int().min(0).max(2_147_483_647).optional(),
  proxyToken: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  injectCredentials: z.record(z.string(), z.record(z.string(), z.string().regex(/^[^\r\n]*$/)).readonly()).readonly().exactOptional(),
}).refine(value => value.mode !== 'proxy' || value.proxyPort !== undefined, {
  path: ['proxyPort'], error: '代理模式必须提供有效端口',
});
