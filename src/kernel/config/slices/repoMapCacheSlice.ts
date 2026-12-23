import { z } from 'zod';
import { ENV } from '../../../contracts/ports/config/envName.ts';
import { DEFAULT_TTL_MS } from '../../context/corpusIndexCache/corpusIndexCacheOptions.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

/** 仅在运行实例启动时解析。0 表示每次复核，保留旧环境键允许的非负小数。 */
export const repoMapCacheSchema = z.strictObject({
  embedBatch: z.number().int().positive().optional(),
  repoMapTtlMs: z.number().nonnegative().default(DEFAULT_TTL_MS),
});

/** 仅有环境键，不增加可从工作区文件设置的字段。 */
export const repoMapCacheSlice = new ConfigSlice(
  'repoMapCache',
  'context-memory',
  repoMapCacheSchema,
  [ENV.repoMapTtlMs, ENV.embedBatch],
  [],
);
