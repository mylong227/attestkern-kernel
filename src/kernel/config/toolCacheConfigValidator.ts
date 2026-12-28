import { z } from 'zod';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';

export const toolCacheSchema = z.strictObject({
  enabled: z.boolean({ error: '必须是布尔值' }).optional(),
  maxEntries: z.int({ error: '必须是正整数' }).positive('必须是正整数').optional(),
}, { error: '应为对象' }).readonly();

/** 确定性读缓存校验器（无状态，可并发复用）。 */
export class ToolCacheConfigValidator {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 校验 `FileConfig.toolCache`：结构 → 未知 key → 类型/区间。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 undefined。
   */
  public static validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validateSchema('toolCache', toolCacheSchema, cfg.toolCache);
  }
}
