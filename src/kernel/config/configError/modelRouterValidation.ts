import type { FileConfig } from '../../../contracts/ports/config/fileConfig.ts';
import { ConfigError } from '../../../contracts/errors/configError.ts';

/**
 * `modelRouter` 段的声明式校验（2026-12-12 CR4 从 `ConfigValidation` 拆出）。
 *
 * 拆类理由：校验逻辑与原类同源（`validateModelRouter` 是它的公开入口），但原文件已到
 * 上帝类阈值；同一段「壳 + 条目 + 角色表」是自洽的一条规则集，独立成类后仍只有一份实现。
 *
 * 本轮加的是**未知键 fail-closed**：此前只校验已知键的类型，拼错 `adaptr`/`provder` 的条目
 * 照样通过校验，装配期 `entry.adapter ?? preset?.adapter ?? 'mock'` 把整条路由静默落到
 * `MockModel`——「看起来跑完了、实际是假模型」，零日志零告警。
 */
export class ModelRouterValidation {
  /** `modelRouter.entries[*]` 允许的键全集（与 `MCP_SERVER_KEYS` 同一口径）。 */
  private static readonly ENTRY_KEYS: ReadonlySet<string> = new Set([
    'model',
    'adapter',
    'provider',
    'baseUrl',
    'apiKey',
    'apiKeyEnv',
    'pricing',
    'maxContextTokens',
  ]);

  /** `modelRouter` 顶层允许的键全集（拼错 `entries`/`strategy` 不再静默）。 */
  private static readonly ROUTER_KEYS: ReadonlySet<string> = new Set([
    'strategy',
    'entries',
    'taskField',
    'roles',
  ]);

  private constructor() {}

  /**
   * 校验 `modelRouter` 段（壳 + 条目 + 角色表）。
   * @param cfg 配置文件视图。
   * @returns 无返回值。
   * @throws ConfigError 形状/未知键/类型/区间不合法时。
   */
  public static validate(cfg: FileConfig): void {
    const router = (cfg as Record<string, unknown>).modelRouter;
    if (router === undefined) {
      return;
    }
    if (
      typeof router !== 'object' ||
      router === null ||
      typeof (router as Record<string, unknown>).strategy !== 'string' ||
      !Array.isArray((router as Record<string, unknown>).entries)
    ) {
      throw new ConfigError(`modelRouter 需含字符串 strategy 与数组 entries`);
    }
    for (const key of Object.keys(router)) {
      if (!ModelRouterValidation.ROUTER_KEYS.has(key)) {
        throw new ConfigError(
          `modelRouter 含未知键 "${String(key)}"（允许：${[...ModelRouterValidation.ROUTER_KEYS].join(' / ')}）——拼错的字段会被静默忽略，故 fail-closed`,
        );
      }
    }
    // 条目级校验（2026-11-27）：此前只校验 strategy/entries 的壳，条目里把 provider 拼错、
    // 把 baseUrl 写成空串都要等到装配期才炸，且错误离配置文件很远。
    // 上面的壳校验已保证 entries 是数组，此处直接按数组读取。
    for (const [index, entry] of (router as { readonly entries: readonly unknown[] }).entries.entries()) {
      ModelRouterValidation.validateEntry(entry, index);
    }
    const roles = (router as Record<string, unknown>).roles;
    if (roles === undefined) {
      return;
    }
    if (typeof roles !== 'object' || roles === null || Array.isArray(roles)) {
      throw new ConfigError(`modelRouter.roles 必须是「角色 → 模型名」对象`);
    }
    for (const [role, model] of Object.entries(roles)) {
      if (typeof model !== 'string' || model === '') {
        throw new ConfigError(`modelRouter.roles["${String(role)}"] 必须是非空字符串`);
      }
    }
  }

  /**
   * 校验单个路由条目。
   * @param entry 条目（外部 JSON，未受信）。
   * @param index 条目下标（错误定位）。
   * @returns 无返回值。
   * @throws ConfigError 未知键/字段类型/取值不合法时。
   */
  private static validateEntry(entry: unknown, index: number): void {
    const where = `modelRouter.entries[${String(index)}]`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new ConfigError(`${where} 必须是对象`);
    }
    const record = entry as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!ModelRouterValidation.ENTRY_KEYS.has(key)) {
        throw new ConfigError(
          `${where} 含未知键 "${String(key)}"（允许：${[...ModelRouterValidation.ENTRY_KEYS].join(' / ')}）——拼错的字段会被静默忽略，故 fail-closed`,
        );
      }
    }
    if (typeof record['model'] !== 'string' || record['model'].trim() === '') {
      throw new ConfigError(`${where}.model 必须是非空字符串`);
    }
    for (const field of ['adapter', 'provider', 'apiKey', 'apiKeyEnv'] as const) {
      const value = record[field];
      if (value !== undefined && (typeof value !== 'string' || value.trim() === '')) {
        throw new ConfigError(`${where}.${field} 必须是非空字符串`);
      }
    }
    const baseUrl = record['baseUrl'];
    if (
      baseUrl !== undefined &&
      (typeof baseUrl !== 'string' || !/^https?:\/\/\S+$/u.test(baseUrl))
    ) {
      throw new ConfigError(`${where}.baseUrl 必须是 http(s) 地址`);
    }
    const pricing = record['pricing'];
    if (pricing !== undefined && (typeof pricing !== 'object' || pricing === null || Array.isArray(pricing))) {
      throw new ConfigError(`${where}.pricing 必须是对象（每百万 token 定价）`);
    }
    const maxContextTokens = record['maxContextTokens'];
    if (
      maxContextTokens !== undefined &&
      (typeof maxContextTokens !== 'number' || !Number.isInteger(maxContextTokens) || maxContextTokens <= 0)
    ) {
      throw new ConfigError(`${where}.maxContextTokens 必须是正整数`);
    }
  }
}
