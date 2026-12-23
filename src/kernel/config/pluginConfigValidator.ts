/**
 * `plugin` 配置段严格校验（fail-closed，M22）。
 *
 * 只拦「写错了」：结构 / 未知 key / 类型 / 权限值域（必须落在 `ALL_PERMISSIONS`）。
 * 与 decisionEngine 校验器同一约定：返回错误消息而非抛 `ConfigError`，避免循环依赖。
 */

import { ALL_PERMISSIONS } from '../plugin/install/permissions.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';

/** `plugin` 段允许的 key 全集（新增配置项必须同时加到 `PluginConfig` 与本表）。 */
const PLUGIN_KEYS: ReadonlySet<string> = new Set(['enabled', 'dir', 'only', 'permissions']);

export class PluginConfigValidator {
  /**
   * 校验 `FileConfig.plugin`。
   * @param cfg 已归一化的分层配置。
   * @returns 首个错误消息；全部合法时 `undefined`。
   */
  public validate(cfg: FileConfig): string | undefined {
    const raw = (cfg as Record<string, unknown>)['plugin'];
    if (raw === undefined) {
      return undefined;
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return `plugin 应为对象（形如 {"enabled":true,"permissions":["fs.read"]}）`;
    }
    const record = raw as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (!PLUGIN_KEYS.has(key)) {
        return `plugin 含未知 key "${String(key)}"（允许：${String([...PLUGIN_KEYS].join(' / '))}）`;
      }
    }
    const enabled = record['enabled'];
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      return `plugin.enabled 必须是布尔值`;
    }
    const dir = record['dir'];
    if (dir !== undefined && (typeof dir !== 'string' || dir.trim() === '')) {
      return `plugin.dir 必须是非空字符串`;
    }
    const only = record['only'];
    if (only !== undefined) {
      if (!Array.isArray(only) || only.some((id) => typeof id !== 'string' || id.trim() === '')) {
        return `plugin.only 必须是非空字符串数组`;
      }
    }
    const permissions = record['permissions'];
    if (permissions !== undefined) {
      if (!Array.isArray(permissions) || permissions.some((p) => typeof p !== 'string')) {
        return `plugin.permissions 必须是字符串数组`;
      }
      for (const permission of permissions as readonly string[]) {
        if (!(ALL_PERMISSIONS as readonly string[]).includes(permission)) {
          return `plugin.permissions 含未知权限 "${String(permission)}"（允许：${String(ALL_PERMISSIONS.join(' / '))}）`;
        }
      }
    }
    return undefined;
  }
}

export const pluginConfigValidator = new PluginConfigValidator();
