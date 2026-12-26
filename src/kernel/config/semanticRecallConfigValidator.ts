import { z } from 'zod';
import type { SemanticRecallConfig } from '../../contracts/ports/config/semanticRecallConfig.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import type { FactoryDefaults } from "./semanticRecallConfigValidator/factoryDefaults.ts";
import { Shape } from '../../foundation/shape/shape.ts';

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY: FactoryDefaults = ConfigSectionGuard.loadDefaults(
  'kernel/semantic-recall',
  Shape.objectOf({ mode: Shape.literal('off', 'on') }),
  "需要 mode: 'off' | 'on'",
);

export const semanticRecallSchema = z.strictObject({
  mode: z.enum(['off', 'on'], { error: "必须为 'off' 或 'on'" }).optional(),
}, { error: '应为对象' }).readonly();

/** 语义召回配置校验器（无状态，可并发复用）。 */
export class SemanticRecallConfigValidator {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 校验 `FileConfig.semanticRecall`：结构 → 未知 key → mode 枚举。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 undefined。
   */
  public static validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validateSchema('semanticRecall', semanticRecallSchema, cfg.semanticRecall);
  }

  /**
   * 「是否应构造嵌入适配器」的单一真源：显式 `mode` 恒优先；段缺省时 env
   * `ATTESTKERN_SEMANTIC_RECALL=1` 作为兼容别名；都未给时回落出厂缺省（off）。
   * @param config 用户段（可 undefined）。
   * @param env 启动时捕获的环境。诊断读取已解析的 mode，无需查询进程环境。
   * @returns 需要构造嵌入适配器为 true。
   */
  public static requested(config?: SemanticRecallConfig, env: Readonly<NodeJS.ProcessEnv> = {}): boolean {
    if (config?.mode !== undefined) {
      return config.mode === 'on';
    }
    if (env[ENV.semanticRecall] === '1') {
      return true;
    }
    return FACTORY.mode === 'on';
  }
}
