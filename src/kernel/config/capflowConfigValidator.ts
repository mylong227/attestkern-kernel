import { z } from 'zod';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ENFORCEMENT_MODES } from '../../contracts/ports/security/enforcementMode.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';

// 本段只约束模式和路径。工作区边界及策略内容仍由策略安装器检查。
export const capFlowSchema = z.strictObject({
  mode: z.enum(ENFORCEMENT_MODES, { error: `必须为 '${ENFORCEMENT_MODES.join("' 或 '")}'` }).optional(),
  policyPath: z.string({ error: '必须是非空字符串' }).regex(/\S/u, '必须是非空字符串').optional(),
}, { error: '应为对象' }).readonly();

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
    return ConfigSectionGuard.validateSchema('capflow', capFlowSchema, cfg.capflow);
  }
}
