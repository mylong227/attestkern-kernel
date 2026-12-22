/**
 * attestkern.json 的嵌套配置编解码（2026-11-22 schema 合并）。
 *
 * 用户配置从 50 个扁平键合并为 19 个语义段：
 *   model / storage / workspace / profile / approval / sandbox / tools / context /
 *   memory / cost / mcp / plugins / skills / media / evolution / decision / capflow / ui / agent
 *
 * - `flatten`：嵌套段 → 扁平 `FileConfig`（内部/旧代码零改动）；旧扁平文件仍可读（兼容迁移）；
 * - `nest`：扁平 → 嵌套段（`ConfigFile.save` 统一写嵌套，新文件不再产生扁平键）；
 * - 未知段/未知键 fail-closed，不静默丢配置。
 */
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import type { ConfigFileGroup } from "./configFileCodec/configFileGroup.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 段名 → 该段允许的扁平字段。 */
export const CONFIG_FILE_GROUPS = {
  model: [
    'modelAdapter',
    'baseUrl',
    'apiKey',
    'apiKeyDpapi',
    'model',
    'reasoning',
    'providerPresets',
    'modelRouter',
    'providerKeys',
    'providerKeysDpapi',
    'modelRetry',
    'modelRetryMaxAttempts',
    'modelRetryBaseDelayMs',
    'modelCircuitBreaker',
    'modelCircuitBreakerThreshold',
    'modelCircuitBreakerOpenMs',
  ],
  storage: ['storageAdapter', 'storageDir'],
  workspace: ['workspace', 'workspaces'],
  profile: ['extends'],
  approval: ['approval', 'approvalSuspend', 'permission', 'escalation', 'calibratedAutonomy', 'rbac'],
  sandbox: ['sandbox', 'elevatedSandbox', 'ssrfPolicy'],
  tools: ['toolCache', 'limits'],
  context: ['retrievalContext', 'semanticRecall', 'contextPolicy', 'interjection'],
  memory: [
    'longTermMemoryEncryption',
    'longTermMemoryGovernance',
    'longTermMemoryKeyFile',
  ],
  cost: ['costBudgetUsd', 'costBudgetOnExceed', 'costBudgetSoftRatio', 'turnCostEnvelopeUsd'],
  mcp: ['mcpServers'],
  plugins: ['plugin', 'pluginProfile', 'capability'],
  skills: ['skills'],
  media: ['media'],
  evolution: ['evolutionRlvr'],
  decision: ['decisionEngine'],
  capflow: ['capflow'],
  ui: ['locale', 'chatMode'],
  agent: ['maxSteps'],
} as const satisfies Record<string, readonly (keyof FileConfig)[]>;
export type { ConfigFileGroup } from "./configFileCodec/configFileGroup.ts";

/** 所有扁平键（用于识别旧格式与严格校验）。 */
const FLAT_KEYS: ReadonlySet<string> = new Set(
  Object.values(CONFIG_FILE_GROUPS).flatMap((keys) => [...keys]),
);

/** 所有段名。 */
const GROUP_NAMES: ReadonlySet<string> = new Set(Object.keys(CONFIG_FILE_GROUPS));

/** 配置编解码。 */
export class ConfigFileCodec {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 嵌套段 → 扁平 `FileConfig`；兼容旧扁平文件。
   *
   * @param raw 已解析的 JSON 对象。
   * @param source 文件路径（错误信息用）。
   * @returns 扁平配置。
   * @throws Error 未知段/未知键/混用旧扁平与新嵌套。
   */
  public static flatten(raw: Record<string, unknown>, source: string): FileConfig {
    const flat: Record<string, unknown> = {};
    let hasFlat = false;
    let hasGroup = false;
    for (const [key, value] of Object.entries(raw)) {
      const isGroup = GROUP_NAMES.has(key) && typeof value === 'object' && value !== null && !Array.isArray(value);
      if (isGroup) {
        hasGroup = true;
        const allowed = new Set<string>(CONFIG_FILE_GROUPS[key as ConfigFileGroup]);
        for (const [field, fieldValue] of Object.entries(value as Record<string, unknown>)) {
          if (!allowed.has(field)) {
            throw new AttestError(ErrorCode.CONFIG_ERROR, `${source}: 配置段 "${key}" 含未知键 "${field}"`);
          }
          flat[field] = fieldValue;
        }
        continue;
      }
      if (FLAT_KEYS.has(key)) {
        hasFlat = true;
        flat[key] = value;
        continue;
      }
      if (GROUP_NAMES.has(key)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `${source}: 配置段 "${key}" 必须是对象`);
      }
      throw new AttestError(ErrorCode.CONFIG_ERROR, `${source}: 未知配置键 "${key}"（旧扁平键或拼写错误）`);
    }
    if (hasFlat && hasGroup) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `${source}: 不能混用旧扁平键与嵌套配置段；请统一为嵌套写法`);
    }
    return flat as FileConfig;
  }

  /**
   * 扁平 `FileConfig` → 嵌套段（省略 undefined/空段）。
   *
   * @param flat 扁平配置。
   * @returns 可落盘的嵌套对象。
   */
  public static nest(flat: FileConfig): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [group, keys] of Object.entries(CONFIG_FILE_GROUPS)) {
      const section: Record<string, unknown> = {};
      for (const key of keys) {
        const value = flat[key];
        if (value !== undefined) section[key] = value;
      }
      if (Object.keys(section).length > 0) out[group] = section;
    }
    return out;
  }
}
