import type { PluginManifest } from '../../contracts/ports/plugin/pluginManifest.ts';
import { DANGEROUS_PERMISSIONS, Permission, type PluginPermission } from './permission.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * Manifest —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class Manifest {
  /**
   * @beta
   * 校验清单权限字符串是否全部合法；非法则抛错（fail-closed）。
   * 返回归一化后的 PluginPermission 列表。
   */
  public static validateManifestPermissions(manifest: PluginManifest): PluginPermission[] {
    const perms: PluginPermission[] = [];
    for (const raw of manifest.permissions ?? []) {
      if (!Permission.isPluginPermission(raw)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, 
          `插件 "${String(manifest.name)}" 声明了未知权限: ${String(raw)}（合法项见 ALL_PERMISSIONS）`,
        );
      }
      perms.push(raw);
    }
    return perms;
  }

  /**
   * @beta
   * 清单是否含危险权限（用于安装时显式提示，非阻断）。
   */
  public static manifestHasDangerous(manifest: PluginManifest): boolean {
    return (manifest.permissions ?? []).some((p) =>
      DANGEROUS_PERMISSIONS.has(p as PluginPermission),
    );
  }

  /**
   * @beta
   * 查询是否命中（名称/描述子串，大小写不敏感）。
   */
  public static manifestMatches(query: string, manifest: PluginManifest): boolean {
    const q = query.toLowerCase();
    return (
      manifest.name.toLowerCase().includes(q) ||
      (manifest.description ?? '').toLowerCase().includes(q)
    );
  }
}

/**
 * @beta
 * 插件清单（attestkern.plugin.json）。
 *
 * 吸收本实现的插件元数据思想，但字段自研、不引入第三方运行时依赖。
 * 清单声明的权限必须在 `ALL_PERMISSIONS` 白名单内，否则安装/加载阶段 fail-closed 拒绝。
 */
export type { PluginManifest } from '../../contracts/ports/plugin/pluginManifest.ts';
export type { PluginDescriptor } from "./manifest/pluginDescriptor.ts";
