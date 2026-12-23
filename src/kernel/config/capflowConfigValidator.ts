/**
 * `capflow` 配置段严格校验（M59 文件面补齐，alpha.21）。
 *
 * 段规格走 {@link ConfigSectionGuard}：`mode` 三态枚举（off/shadow/enforce）、
 * `policyPath` 非空字符串（缺省随包默认策略）。策略文件本身的 Schema 校验仍在
 * `CapFlowPolicy` 构造期 fail-closed 完成——这里只校验配置段形状。
 */

import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ENFORCEMENT_MODES } from '../../contracts/ports/security/enforcementMode.ts';
import { ConfigSectionGuard, type SectionSpec } from './configSectionGuard.ts';

/** 段规格（键即允许 key 全集）。 */
const SPEC: SectionSpec = {
  name: 'capflow',
  fields: {
    mode: { kind: 'enum', values: ENFORCEMENT_MODES },
    policyPath: { kind: 'string' },
  },
};

/** 能力数据流防火墙校验器（无状态，可并发复用）。 */
export class CapFlowConfigValidator {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 校验 `FileConfig.capflow`：结构 → 未知 key → 枚举/字符串。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 undefined。
   */
  public static validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validate(SPEC, (cfg as Record<string, unknown>).capflow);
  }
}
