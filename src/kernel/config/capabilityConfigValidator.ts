/**
 * `capability` 配置段校验（Wave B · ADR-0009）。
 *
 * 只拦「写错了」（未知 key / 类型不符 / 枚举越界），**不做业务收敛**：默认档的优先级与最终取值
 * 由装配器 `CapabilityStackAssembler` 决定并回显——与 `media`/`ssrfPolicy` 两段同一条分工。
 *
 * 为什么必须严格：`capability` 段里写错的键（如 `isolationDefault` 少个 s）若被静默忽略，
 * 使用者会以为「隔离档已收紧」，实际跑的是默认档——这正是本仓反复登记的「声明未接入」形态，
 * 且落在**安全档位**上，代价最高。
 */
import { z } from 'zod';
import { ISOLATION_LEVEL_ORDER, TRUST_TIER_ORDER } from '../../contracts/ports/capability.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';

const sourcesError = '必须是字符串数组';

export const capabilitySchema = z.strictObject({
  enabled: z.boolean({ error: '必须是布尔值' }).exactOptional(),
  sources: z.array(z.string({ error: sourcesError }), { error: sourcesError }).readonly().exactOptional(),
  isolationDefaults: z.strictObject({
    trustTier: z.enum(TRUST_TIER_ORDER, { error: `取值非法（可用：${TRUST_TIER_ORDER.join(' / ')}）` }).exactOptional(),
    isolation: z.enum(ISOLATION_LEVEL_ORDER, { error: `取值非法（可用：${ISOLATION_LEVEL_ORDER.join(' / ')}）` }).exactOptional(),
  }, { error: '必须是对象' }).readonly().exactOptional(),
}, { error: '段必须是对象' }).readonly();

/** `capability` 配置段校验器（纯静态，无状态）。 */
export class CapabilityConfigValidator {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 校验 `capability` 段。
   * @param file 已归一化的文件配置
   * @returns undefined = 通过；否则为可行动的错误消息
   */
  public static validate(file: FileConfig): string | undefined {
    return ConfigSectionGuard.validateSchema('capability', capabilitySchema, file.capability);
  }
}
