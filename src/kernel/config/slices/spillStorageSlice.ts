import { z } from 'zod';
import { ConfigSlice } from '../schema/configSlice.ts';
import { DEFAULT_SPILL_MAX_FILES } from '../../adapters/storage/install/session.ts';

// 保留现有文件存储默认值。0 只关闭文件个数限制，字节上限仍生效。
const schema = z.strictObject({
  spillAdapter: z.enum(['memory', 'file']).default('file'),
  spillMaxFiles: z.number().int().nonnegative().default(DEFAULT_SPILL_MAX_FILES),
});

export const spillStorageSlice = new ConfigSlice('spillStorage', 'persistence', schema, [], []);
