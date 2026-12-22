/**
 * 配置分区视图（`ResolvedConfig` 的语义读面）。
 *
 * `ResolvedConfig` 是组合根的统一注入契约（端口 + 开关 + 数值；字段总数由 `drift:check` 实测），
 * 调用方直接 `runtime.config.xxx` 时看不出字段属于哪个域，也无法在 review 时
 * 判断“这个模块该碰哪些配置”。本类提供**只读分区**：
 *
 *  - 每个分区是一组 `keyof ResolvedConfig` 的白名单（`CONFIG_SECTION_KEYS`）；
 *  - `of(config, section)` 返回 `Pick<ResolvedConfig, keys>` 的冻结视图；
 *  - 旧字段与旧读取全部保留（零破坏），新代码优先用分区视图；
 *  - 新增分区字段只改这一张表，不需要在调用点重复列字段名。
 *
 * 启动时把冻结视图保存在其配置实例上。复制配置时不继承视图，防止使用旧的覆盖值。
 * 未经组合根冻结的配置按调用投影，保留直接构造的读取语义。
 */
import type { ResolvedConfig } from './resolvedConfig.ts';
import type { ConfigSection } from "./configSections/configSection.ts";

/** 分区 → 字段白名单（顺序即视图键序）。 */
export const CONFIG_SECTION_KEYS = {
  model: [
    'model',
    'reasoning',
    'fallbackModel',
    'turnTokenBudget',
    'turnCostEnvelopeUsd',
  ],
  workspace: ['workspaceRoot', 'planMode', 'auditRecords', 'auditPrincipal'],
  tools: [
    'tools',
    'interjection',
    'retrievalContext',
    'contextPolicy',
    'toolCallTimeoutMs',
    'promptInjectionGuardWeakPolicy',
    'repoMapContext',
    'todo',
    'maxSteps',
    'promptInjectionGuard',
    'promptInjectionGuardThresholds',
    'selfVerify',
    'semanticRecall',
    'compactionMaxTokens',
    'compactionKeepRecent',
    'compactionDeterministicShrink',
    'nativeTokenAccounting',
  ],
  security: [
    'approvals',
    'approvalSuspend',
    'delegation',
    'delegationSigner',
    'delegationTrust',
    'delegationRevocations',
    'delegationUsage',
    'capflow',
    'capflowAssessor',
    'capflowInheritedTask',
    'calibratedApproval',
    'effectJournal',
    'sandbox',
    'elevatedSandbox',
    'rbac',
    'ctaStepUp',
    'ctaMode',
    'authZenPolicy',
    'authZenEvaluator',
  ],
  memory: [
    'longTermMemory',
    'longTermMemoryScope',
    'scratchpad',
    'memoryExtractor',
    'retrieval',
    'spill',
  ],
  platform: [
    'pluginStack',
    'skillRegistry',
    'mcpServers',
    'identity',
    'mcpTasks',
    'mcpCta',
    'fragments',
    'mediaStack',
    'limits',
  ],
} as const satisfies Record<string, readonly (keyof ResolvedConfig)[]>;
export type { ConfigSection } from "./configSections/configSection.ts";
export type { ConfigSectionView } from "./configSections/configSectionView.ts";
export type { ConfigView } from "./configSections/configView.ts";

import type { ConfigSectionView } from "./configSections/configSectionView.ts";

import type { ConfigView } from "./configSections/configView.ts";

/** 配置分区视图工厂（纯静态，无状态）。 */
export class ConfigSections {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /** 仅供装配完成时调用。非枚举绑定不进入配置序列化或对象展开。 */
  public static freeze(config: ResolvedConfig): ResolvedConfig {
    Object.defineProperty(config, viewKey, { value: ConfigSections.view(config) });
    return Object.freeze(config);
  }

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
    const ready = ConfigSections.boundView(config);
    if (ready !== undefined) return ready[section];
    const view: Record<string, unknown> = {};
    for (const key of CONFIG_SECTION_KEYS[section]) {
      view[key] = config[key];
    }
    return Object.freeze(view) as ConfigSectionView<K>;
  }

  /**
   * 一次性构造全部分区视图（Agent 等长生命周期对象缓存复用）。
   *
   * @param config 已解析配置。
   * @returns 冻结的全量分区视图。
   */
  public static view(config: ResolvedConfig): ConfigView {
    const ready = ConfigSections.boundView(config);
    if (ready !== undefined) return ready;
    const view: Record<string, unknown> = {};
    for (const section of Object.keys(CONFIG_SECTION_KEYS) as ConfigSection[]) {
      view[section] = ConfigSections.of(config, section);
    }
    return Object.freeze(view) as ConfigView;
  }

  private static boundView(config: ResolvedConfig & { readonly [viewKey]?: ConfigView }): ConfigView | undefined {
    return config[viewKey];
  }
}

const viewKey = Symbol('configSections');
