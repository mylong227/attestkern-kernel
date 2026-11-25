import type { PluginPermission } from "../permission.ts";

/**
 * @beta
 * 权限校验结果。
 */
export interface PermissionDecision {
  readonly allowed: boolean;
  /** 未被白名单放行的权限（为空即完全允许）。 */
  readonly missing: readonly PluginPermission[];
}
