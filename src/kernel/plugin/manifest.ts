import type { PluginManifest } from '../../contracts/ports/plugin/pluginManifest.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { API_VERSION } from '../../contracts/version.ts';
import { createRequire } from 'node:module';
import { DANGEROUS_PERMISSIONS, Permission, type PluginPermission } from './permission.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

const hostPackage = createRequire(import.meta.url)('../../../package.json') as { readonly version: string };

/**
 * Manifest —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class Manifest {
  public static readonly HOST_VERSION = hostPackage.version;
  private static readonly DATA_KEY = Shape.matching(/^[A-Za-z0-9._-]{1,128}$/u);
  private static readonly FIELDS = Shape.objectOf({
    version: Shape.isString,
    entry: Shape.optional(Shape.isString),
    dataVersion: Shape.optional(Shape.matching(/\S/u)),
    permissions: Shape.optional(Shape.arrayOf(Shape.isString)),
    contributions: Shape.optional(Shape.objectOf({
      tools: Shape.arrayOf(Shape.isString), rpc: Shape.arrayOf(Shape.isString),
    })),
    migration: Shape.optional(Shape.objectOf({
      from: Shape.matching(/\S/u),
      rename: Shape.recordOf(Manifest.DATA_KEY),
      remove: Shape.optional(Shape.arrayOf(Manifest.DATA_KEY)),
    })),
  });

  public static compatibility(manifest: Partial<PluginManifest>, required = false) {
    const declared = manifest.compatibility;
    if (declared === undefined && !required) return 'legacy' as const;
    return declared?.apiVersion === API_VERSION && declared.hostVersion === Manifest.HOST_VERSION
      ? 'compatible' as const : 'incompatible' as const;
  }

  public static safeName(name: string): string {
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(name) || name.endsWith('.')) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '插件名非法（拒绝路径穿越）');
    }
    return name;
  }

  public static safeEntry(entry: string): string {
    if (typeof entry !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(entry) || entry.includes('..') ||
        entry.split('/').some((part) => part === '' || part === '.')) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '插件 entry 非法（入口非法，拒绝路径穿越）');
    }
    return entry;
  }

  /** 预览可以列出未知权限和不兼容版本，但不能接受未定义行为的迁移。 */
  public static checkFields(manifest: PluginManifest): void {
    if (!Manifest.FIELDS(manifest)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '插件清单字段或迁移格式非法');
    }
    if (manifest.migration) {
      const { rename, remove = [] } = manifest.migration;
      const keys = [...Object.keys(rename), ...Object.values(rename), ...remove];
      if (!manifest.dataVersion || !keys.every(Manifest.DATA_KEY) || new Set(keys).size !== keys.length) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '插件迁移键冲突或缺少目标数据版本');
      }
    }
  }

  public static check(manifest: PluginManifest, required = false): void {
    Manifest.safeName(manifest.name);
    Manifest.checkFields(manifest);
    Manifest.safeEntry(manifest.entry ?? 'index.js');
    Manifest.validateManifestPermissions(manifest);
    if (Manifest.compatibility(manifest, required) === 'incompatible') {
      throw new AttestError(ErrorCode.NOT_SUPPORTED, '插件与宿主或 API 版本不兼容');
    }
  }

  public static sameSet(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && new Set(a).size === a.length && a.every((value) => b.includes(value));
  }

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
