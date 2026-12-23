import { z } from 'zod';

import { ConfigSlice } from '../schema/configSlice.ts';
import { DEFAULT_RETRY_POLICY } from '../../adapters/model/retryingModel.ts';
import { DEFAULT_FAILURE_THRESHOLD, DEFAULT_OPEN_MS } from '../../util/concurrency/circuitBreaker.ts';

/**
 * 模型访问配置切片：重试与熔断的开关/参数（阶段 1 首条垂直链）。
 *
 * 默认值与现行行为逐字等价，出处集中在本 schema（不再散落在 configBuilder 的 `??`
 * 与适配器常量）：
 * - retry 默认开、maxAttempts=3、baseDelayMs=500、maxDelayMs=15000、jitter=0.1
 *   （原 `DEFAULT_RETRY_POLICY`，本切片从其读取以保持单一数值来源）；
 * - circuit 默认开、threshold=5、openMs=30000（原 CircuitBreaker 常量）。
 *
 * 语义：retry/circuit 的 `false` 是显式关闭；attempts/delay/threshold/openMs 必须为正整数；
 * jitter 为 0..1；未知键 fail-closed。跨字段：`maxDelayMs >= baseDelayMs`。
 */
export const modelAccessSchema = z
  .strictObject({
    retryEnabled: z.boolean().default(true),
    maxAttempts: z.number().int().min(1).default(DEFAULT_RETRY_POLICY.maxAttempts),
    baseDelayMs: z.number().int().min(0).default(DEFAULT_RETRY_POLICY.baseDelayMs),
    maxDelayMs: z.number().int().min(0).default(DEFAULT_RETRY_POLICY.maxDelayMs),
    jitter: z.number().min(0).max(1).default(DEFAULT_RETRY_POLICY.jitter),
    circuitEnabled: z.boolean().default(true),
    failureThreshold: z.number().int().min(1).default(DEFAULT_FAILURE_THRESHOLD),
    openMs: z.number().int().min(1).default(DEFAULT_OPEN_MS),
  })
  .refine((cfg) => cfg.maxDelayMs >= cfg.baseDelayMs, {
    message: 'modelAccess.maxDelayMs 不得小于 baseDelayMs',
    path: ['maxDelayMs'],
  });

/** 模型访问切片实例（唯一解析入口；env 键目前无，保留声明位供后续 env 链迁移）。 */
export const modelAccessSlice = new ConfigSlice(
  'modelAccess',
  'model-access',
  modelAccessSchema,
  [],
  [
    'modelRetry',
    'modelRetryMaxAttempts',
    'modelRetryBaseDelayMs',
    'modelCircuitBreaker',
    'modelCircuitBreakerThreshold',
    'modelCircuitBreakerOpenMs',
  ],
);

