/**
 * `toolCache` 配置段严格校验（M56 文件面补齐，alpha.21）。
 *
 * 段规格走 {@link ConfigSectionGuard}（未知 key / 类型分派单一实现）：
 * `enabled` 布尔、`maxEntries` 正整数。缺省不配置 = 不包装读缓存（零行为变更）。
 */

import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard, type SectionSpec } from './configSectionGuard.ts';

/** 段规格（键即允许 key 全集）。 */
const SPEC: SectionSpec = {
  name: 'toolCache',
  fields: {
    enabled: { kind: 'boolean' },
    maxEntries: { kind: 'positiveInt' },
  },
};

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
    return ConfigSectionGuard.validate(SPEC, (cfg as Record<string, unknown>).toolCache);
  }
}
