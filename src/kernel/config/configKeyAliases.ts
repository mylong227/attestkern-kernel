import { log } from '../util/api/logging.ts';

/**
 * 配置键别名（snake/kebab → camelCase）的**唯一**实现。
 *
 * 为什么要独立成模块：`ConfigError.normalizeConfig` 与工作区信任闸都要把同一份原始配置
 * 归一化到标准键；若各写一份别名表，任何一边漏掉 `base_url`/`elevated_sandbox` 都会造成
 * 「实际加载了、信任决策却没看见」的绕过（2026-10-22 评审实测）。
 *
 * ## 一次性 legacy codec（架构优化阶段 1 步骤 6）
 *
 * 本表**只做旧键→规范键的过渡映射**，不再扩充：`REMOVAL_VERSION` 起不再接受新别名，
 * 命中即告警（本方法只在配置加载期调用，非热路径）。宿主应改用 `MAP` 的规范键（新键即 slice key）。
 * 删除窗口见 {@link REMOVAL_VERSION} / {@link REMOVAL_DATE}；到期随配置单源迁移一并移除本类。
 *
 * 本类**不 import 任何配置实现**（仅 `util/logger`，无环），避免 `configError ↔ workspaceTrust` 依赖环。
 */
export class ConfigKeyAliases {
  /** 别名退役起始版本：自此版起新配置不得再用别名，命中仅作过渡兼容。 */
  public static readonly REMOVAL_VERSION = '0.3.0';
  /** 别名计划删除日期（与 ADR-005 到期节奏一致，阶段 5 前清理）。 */
  public static readonly REMOVAL_DATE = '2027-06-30';
  /** 原始键 → 标准键。 */
  public static readonly MAP: Readonly<Record<string, string>> = {
    model_adapter: 'modelAdapter',
    'model-adapter': 'modelAdapter',
    base_url: 'baseUrl',
    'base-url': 'baseUrl',
    api_key: 'apiKey',
    'api-key': 'apiKey',
    storage_adapter: 'storageAdapter',
    'storage-adapter': 'storageAdapter',
    storage_dir: 'storageDir',
    'storage-dir': 'storageDir',
    elevated_sandbox: 'elevatedSandbox',
    'elevated-sandbox': 'elevatedSandbox',
    max_steps: 'maxSteps',
    'max-steps': 'maxSteps',
    model_circuit_breaker: 'modelCircuitBreaker',
    'model-circuit-breaker': 'modelCircuitBreaker',
    model_circuit_breaker_threshold: 'modelCircuitBreakerThreshold',
    'model-circuit-breaker-threshold': 'modelCircuitBreakerThreshold',
    model_circuit_breaker_open_ms: 'modelCircuitBreakerOpenMs',
    'model-circuit-breaker-open-ms': 'modelCircuitBreakerOpenMs',
    // P5：成本预算（snake / kebab / 缩写别名）。
    cost_budget_usd: 'costBudgetUsd',
    'cost-budget-usd': 'costBudgetUsd',
    cost_budget: 'costBudgetUsd',
    'cost-budget': 'costBudgetUsd',
    cost_budget_on_exceed: 'costBudgetOnExceed',
    'cost-budget-on-exceed': 'costBudgetOnExceed',
    cost_budget_soft_ratio: 'costBudgetSoftRatio',
    'cost-budget-soft-ratio': 'costBudgetSoftRatio',
  };

  /**
   * 把原始键归一化为标准键（无别名时原样返回）。
   * @param rawKey 原始键。
   * @returns 标准键。
   */
  public static canonical(rawKey: string): string {
    // `hasOwn` 判定（2026-11-10 审计）：普通对象字面量的 `MAP['__proto__']` 会命中原型，
    // 返回对象而非字符串，后续 `key in ...` 抛 TypeError（不是可读的 ConfigError）。
    if (!Object.hasOwn(ConfigKeyAliases.MAP, rawKey)) return rawKey;
    // hasOwn 已保证命中 ⇒ 取值恒为字符串（断言只为去掉不可达兜底）。
    const standard = ConfigKeyAliases.MAP[rawKey] as string;
    log.warn('config.alias.deprecated', {
      from: rawKey,
      to: standard,
      removeIn: ConfigKeyAliases.REMOVAL_VERSION,
      removeBy: ConfigKeyAliases.REMOVAL_DATE,
    });
    return standard;
  }
}
