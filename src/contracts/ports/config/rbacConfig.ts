
import type { RbacRoleConfig } from "./rbacConfig/rbacRoleConfig.ts";
export type { RbacRoleConfig } from "./rbacConfig/rbacRoleConfig.ts";

/** RBAC 配置段。 */
export interface RbacConfig {
  /** 是否启用角色门禁（缺省/非 true = 不启用，**零行为变更**）。 */
  readonly enabled?: boolean | undefined;
  /** 本次会话的角色名（未启用时忽略；启用而缺省 ⇒ 组合根按 fail-closed 处理）。 */
  readonly role?: string | undefined;
  /** 角色表（给出即**整体替换**内建三角色）。 */
  readonly roles?: Readonly<Record<string, RbacRoleConfig>> | undefined;
}
