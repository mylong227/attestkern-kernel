/**
 * `semanticRecall` 配置段严格校验（M61，fail-closed）。
 *
 * 校验逻辑收敛到 {@link ConfigSectionGuard}（P2-7：段校验器家族去重——规格即数据）；
 * 本类保留三件事：段规格、`configError` 注册项、`requested` 单一真源——装配层
 * （`ConfigFactory.buildEmbeddingPort`）与诊断层（`KernelSentinel` / `capabilities`）
 * 共用同一判定，杜绝「装配开、诊断报 off」的双口径。
 */

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { SemanticRecallConfig } from '../../contracts/ports/config/semanticRecallConfig.ts';
import type { FileConfig } from './configFile.ts';
import { ConfigSectionGuard, type SectionSpec } from './configSectionGuard.ts';
import { ENV, KernelEnv } from './kernelEnv.ts';
import type { FactoryDefaults } from "./semanticRecallConfigValidator/factoryDefaults.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 出厂缺省（模块加载期读出；缺失/残缺当场抛错——安全默认档不允许静默降级）。 */
const FACTORY = (() => {
  const file = fileURLToPath(new URL('../../../defaults/kernel/semantic-recall.json', import.meta.url));
  // 模块加载期守卫：仓内 defaults/*.json 恒存在且形状合法，损坏属发布包完整性故障（单测不可构造）
  /* v8 ignore start */
  if (!existsSync(file)) {
    throw new AttestError(ErrorCode.INVALID_ARGUMENT, `defaults/kernel/semantic-recall.json 缺失（安全默认档不允许静默降级）`);
  }
  /* v8 ignore stop */
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<FactoryDefaults>;
  // 模块加载期守卫：仓内 defaults/*.json 恒存在且形状合法，损坏属发布包完整性故障（单测不可构造）
  /* v8 ignore start */
  if (raw.mode !== 'off' && raw.mode !== 'on') {
    throw new AttestError(ErrorCode.INVALID_ARGUMENT, `defaults/kernel/semantic-recall.json 形状非法（需要 mode: 'off' | 'on'）`);
  }
  /* v8 ignore stop */
  return raw as FactoryDefaults;
})();

/** 段规格（声明式；错误文案由组合子通用模板产出，路径 `semanticRecall.*`）。 */
const SPEC: SectionSpec = {
  name: 'semanticRecall',
  fields: { mode: { kind: 'enum', values: ['off', 'on'] } },
};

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
    return ConfigSectionGuard.validate(SPEC, (cfg as Record<string, unknown>).semanticRecall);
  }

  /**
   * 「是否应构造嵌入适配器」的单一真源：显式 `mode` 恒优先；段缺省时 env
   * `ATTESTKERN_SEMANTIC_RECALL=1` 作为兼容别名；都未给时回落出厂缺省（off）。
   * @param config 用户段（可 undefined）。
   * @returns 需要构造嵌入适配器为 true。
   */
  public static requested(config?: SemanticRecallConfig): boolean {
    if (config?.mode !== undefined) {
      return config.mode === 'on';
    }
    if (KernelEnv.raw(ENV.semanticRecall) === '1') {
      return true;
    }
    return FACTORY.mode === 'on';
  }
}
