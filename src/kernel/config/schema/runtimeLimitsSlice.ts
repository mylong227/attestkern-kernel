import { z } from 'zod';
import type { ResolvedRuntimeLimits } from '../../../contracts/ports/config/runtimeLimits/resolvedRuntimeLimits.ts';
import type { LimitEntry } from '../../../contracts/ports/config/runtimeLimits/limitEntry.ts';
import { LIMIT_SCHEMA, type LimitBound, type LimitSection } from './runtimeLimitsSchema.ts';
import { ConfigSlice } from './configSlice.ts';

// 解析 JSON 默认值和构造 schema 必须共用同一份键集合与范围。
export { LIMIT_ENTRY_KEYS, LIMIT_ENV_NAME, LIMIT_SCHEMA, LIMIT_SECTIONS } from './runtimeLimitsSchema.ts';

/** 历史宽松入口与 JSON 中的严格入口分开处理，显式配置始终严格。 */
export const LEGACY_LIMIT_ENV: Readonly<Record<string, string>> = Object.freeze({
  'tools.shellConcurrency': 'ATTESTKERN_SHELL_CONCURRENCY',
  'tools.shellQueuePerSession': 'ATTESTKERN_SHELL_QUEUE_PER_SESSION',
  'tools.shellQueueTotal': 'ATTESTKERN_SHELL_QUEUE_TOTAL',
  'media.processConcurrency': 'ATTESTKERN_MEDIA_PROCESS_CONCURRENCY',
});

const bounded = (bounds: LimitBound) => z.number().int().min(bounds.min).max(bounds.max);

// 构造前已核对每段每键都有数据。字段范围只取 LIMIT_SCHEMA，默认值只取本实例的数据文件。
const section = <S extends LimitSection>(name: S, entries: ReadonlyMap<string, LimitEntry>) => {
  const fields = Object.entries(LIMIT_SCHEMA[name]).map(([key, bounds]) => {
    const entry = entries.get(`${name}.${key}`)!;
    return [key, bounded(bounds).default(entry.value)] as const;
  });
  const shape = Object.fromEntries(fields) as {
    [K in keyof ResolvedRuntimeLimits[S]]: z.ZodDefault<z.ZodNumber>;
  };
  return z.strictObject(shape).readonly();
};

export class RuntimeLimitsSlice {
  public static create(entries: ReadonlyMap<string, LimitEntry>) {
    const schema = z.strictObject({
      http: section('http', entries).prefault({}),
      preview: section('preview', entries).prefault({}),
      media: section('media', entries).prefault({}),
      tools: section('tools', entries).prefault({}),
      browser: section('browser', entries).prefault({}),
      lsp: section('lsp', entries).prefault({}),
      maintenance: section('maintenance', entries).prefault({}),
    }).readonly();
    const envKeys = [...entries].flatMap(([path, entry]) => {
      const name = entry.env ?? LEGACY_LIMIT_ENV[path];
      return name === undefined ? [] : [name];
    });
    return new ConfigSlice('limits', 'tools', schema, envKeys, ['limits']);
  }

  public static validValue(value: unknown, bounds: LimitBound): value is number {
    return bounded(bounds).safeParse(value).success;
  }
}
