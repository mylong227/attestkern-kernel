import { z } from 'zod';
import type { RetrievalContextConfig } from '../../contracts/ports/config/retrievalContextConfig.ts';
import type { RetrievalContextPolicy } from '../../contracts/ports/context/retrievalContextPort.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';
import type { FactoryDefaults } from "./retrievalContextConfigValidator/factoryDefaults.ts";
import { Shape } from '../../foundation/shape/shape.ts';

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY: FactoryDefaults = ConfigSectionGuard.loadDefaults(
  'kernel/retrieval-context',
  Shape.objectOf({
    mode: Shape.literal('off', 'bm25'),
    maxSnippets: Shape.isNumber,
    maxTokens: Shape.isNumber,
    rewriter: Shape.literal('off', 'model'),
    rerank: Shape.literal('off', 'model'),
  }),
  '需要 mode/maxSnippets/maxTokens/rewriter/rerank',
);

const positiveInt = z.int({ error: '必须是正整数' }).positive('必须是正整数').optional();
const modelMode = z.enum(['off', 'model'], { error: "必须为 'off' 或 'model'" }).optional();

export const retrievalContextSchema = z.strictObject({
  mode: z.enum(['off', 'bm25'], { error: "必须为 'off' 或 'bm25'" }).optional(),
  maxSnippets: positiveInt,
  maxTokens: positiveInt,
  rewriter: modelMode,
  rerank: modelMode,
}, { error: '应为对象' }).readonly();

/** 检索供给配置校验器（无状态，可并发复用）。 */
export class RetrievalContextConfigValidator {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 校验 `FileConfig.retrievalContext`：结构 → 未知 key → mode 枚举 → 上界区间（正整数）。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 undefined。
   */
  public static validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validateSchema('retrievalContext', retrievalContextSchema, cfg.retrievalContext);
  }

  /**
   * 解析段为运行时形状（与 validate 同源；用户键逐键覆盖出厂缺省）。
   * mode 做**白名单复核**（review-r5 P2-10）：直构 `Agent` 绕过文件层校验时，非法值
   * fail-closed 回落出厂缺省（off），绝不把未知枚举当 bm25 放行。
   * @param config 用户段（可 undefined = 全默认 + off）。
   * @returns 组装直用的解析结论。
   */
  public static resolve(config?: RetrievalContextConfig): RetrievalContextPolicy {
    const mode = config?.mode === 'bm25' || config?.mode === 'off' ? config.mode : FACTORY.mode;
    const rewriter =
      config?.rewriter === 'model' || config?.rewriter === 'off' ? config.rewriter : FACTORY.rewriter;
    const rerank =
      config?.rerank === 'model' || config?.rerank === 'off' ? config.rerank : FACTORY.rerank;
    return {
      mode,
      rewriter,
      rerank,
      maxSnippets: config?.maxSnippets ?? FACTORY.maxSnippets,
      maxTokens: config?.maxTokens ?? FACTORY.maxTokens,
    };
  }
}
