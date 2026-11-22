/**
 * 配置分区视图（`ResolvedConfig` 的语义读面）。
 *
 * `ResolvedConfig` 是组合根的统一注入契约（140 个字段：端口 + 开关 + 数值），
 * 调用方直接 `runtime.config.xxx` 时看不出字段属于哪个域，也无法在 review 时
 * 判断“这个模块该碰哪些配置”。本类提供**只读分区**：
 *
 *  - 每个分区是一组 `keyof ResolvedConfig` 的白名单（`CONFIG_SECTION_KEYS`）；
 *  - `of(config, section)` 返回 `Pick<ResolvedConfig, keys>` 的冻结视图；
 *  - 旧字段与旧读取全部保留（零破坏），新代码优先用分区视图；
 *  - 新增分区字段只改这一张表，不需要在调用点重复列字段名。
 *
 * 这不是“再包一层配置对象”：视图不复制端口、不缓存、不改变优先级，只是把
 * “哪些字段属于哪个域”变成可机检的数据。
 */
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';

/** 分区 → 字段白名单（顺序即视图键序）。 */
export const CONFIG_SECTION_KEYS = {
  model: ['model', 'reasoning', 'turnTokenBudget', 'turnCostEnvelopeUsd'],
  workspace: ['workspaceRoot', 'planMode', 'auditRecords', 'auditPrincipal'],
  tools: [
    'tools',
    'promptInjectionGuard',
    'promptInjectionGuardThresholds',
    'selfVerify',
    'semanticRecall',
    'contextPolicy',
    'compactionMaxTokens',
  ],
  security: [
    'approvals',
    'sandbox',
    'elevatedSandbox',
    'rbac',
    'capflow',
    'capflowAssessor',
    'ctaStepUp',
  ],
  memory: [
    'longTermMemory',
    'scratchpad',
    'memoryExtractor',
    'retrieval',
    'repoMapContext',
  ],
  platform: [
    'pluginStack',
    'skillRegistry',
    'mcpServers',
    'identity',
    'calibratedApproval',
    'mediaStack',
  ],
} as const satisfies Record<string, readonly (keyof ResolvedConfig)[]>;

/** 分区名。 */
export type ConfigSection = keyof typeof CONFIG_SECTION_KEYS;

/** 某分区的只读视图类型。 */
export type ConfigSectionView<K extends ConfigSection> = Readonly<
  Pick<ResolvedConfig, (typeof CONFIG_SECTION_KEYS)[K][number]>
>;

/** 配置分区视图工厂（纯静态，无状态）。 */
export class ConfigSections {
  private constructor() {}

  /**
   * 取一个分区的只读视图（对象本身冻结；端口引用原样）。
   *
   * @param config 已解析配置。
   * @param section 分区名。
   * @returns 该分区的字段视图。
   */
  public static of<K extends ConfigSection>(
    config: ResolvedConfig,
    section: K,
  ): ConfigSectionView<K> {
    const view: Record<string, unknown> = {};
    for (const key of CONFIG_SECTION_KEYS[section]) {
      view[key] = config[key];
    }
    return Object.freeze(view) as ConfigSectionView<K>;
  }
}
