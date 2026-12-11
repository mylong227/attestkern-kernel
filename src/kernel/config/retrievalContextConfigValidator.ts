/**
 * `retrievalContext` 配置段严格校验（M60，fail-closed）。
 *
 * 校验逻辑收敛到 {@link ConfigSectionGuard}（P2-7：段校验器家族去重——规格即数据）；
 * 本类保留段规格、`configError` 注册项与 `resolve`（校验与解析同源：配置层说合法、
 * 运行时必须同样合法）。
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { RetrievalContextConfig } from '../../contracts/ports/config/retrievalContextConfig.ts';
import type { RetrievalContextPolicy } from '../../contracts/ports/context/retrievalContextPort.ts';
import type { FileConfig } from './configFile.ts';
import { ConfigSectionGuard, type SectionSpec } from './configSectionGuard.ts';
import type { FactoryDefaults } from "./retrievalContextConfigValidator/factoryDefaults.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY = (() => {
  const file = fileURLToPath(new URL('../../../defaults/kernel/retrieval-context.json', import.meta.url));
  // 模块加载期守卫：仓内 defaults/*.json 恒存在且形状合法，损坏属发布包完整性故障（单测不可构造）
  /* v8 ignore start */
  if (!existsSync(file)) {
    throw new AttestError(ErrorCode.INVALID_ARGUMENT, `defaults/kernel/retrieval-context.json 缺失（安全默认档不允许静默降级）`);
  }
  /* v8 ignore stop */
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<FactoryDefaults>;
  // 模块加载期守卫：仓内 defaults/*.json 恒存在且形状合法，损坏属发布包完整性故障（单测不可构造）
  /* v8 ignore start */
  if (
    (raw.mode !== 'off' && raw.mode !== 'bm25') ||
    typeof raw.maxSnippets !== 'number' ||
    !Number.isInteger(raw.maxSnippets) ||
    raw.maxSnippets < 1 ||
    typeof raw.maxTokens !== 'number' ||
    !Number.isInteger(raw.maxTokens) ||
    raw.maxTokens < 1
  ) {
    throw new AttestError(ErrorCode.INVALID_ARGUMENT, `defaults/kernel/retrieval-context.json 形状非法（需要 mode/maxSnippets/maxTokens）`);
  }
  /* v8 ignore stop */
  return raw as FactoryDefaults;
})();

/** 段规格（声明式；错误文案由组合子通用模板产出，路径 `retrievalContext.*`）。 */
const SPEC: SectionSpec = {
  name: 'retrievalContext',
  fields: {
    mode: { kind: 'enum', values: ['off', 'bm25'] },
    maxSnippets: { kind: 'positiveInt' },
    maxTokens: { kind: 'positiveInt' },
    rewriter: { kind: 'enum', values: ['off', 'model'] },
    rerank: { kind: 'enum', values: ['off', 'model'] },
  },
};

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
    return ConfigSectionGuard.validate(SPEC, (cfg as Record<string, unknown>).retrievalContext);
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
