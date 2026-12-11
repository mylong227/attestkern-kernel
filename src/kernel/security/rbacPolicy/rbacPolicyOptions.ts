import type { RoleName } from '../../../contracts/ports/security/rolePolicy/roleName.ts';
import type { RoleSpec } from "./roleSpec.ts";

/** 策略装配项。 */
export interface RbacPolicyOptions {
  /**
   * 工具清单（用于判定"是否已登记"与"哪些是写类"）。
   *
   * 可以给静态数组，也可以给**提供器**（每次裁决时求值）。为什么需要提供器
   * （2026-11-11 审计 P2）：MCP / 插件 / 宿主动态注册的工具在 `Runtime.createRuntime`
   * **之后**才进注册表，构造期快照会把它们永久判成「未登记」（连 admin 的 `*` 也救不回）。
   * 缺省取 `TOOL_NAMES` 的全部登记项（静态，不依赖运行时状态）。
   */
  readonly toolCatalog?: readonly string[] | (() => readonly string[]) | undefined;
  /** 角色表覆盖（缺省内建三角色；给出即**整体替换**，避免"半覆盖"产生难以推理的混合语义）。 */
  readonly roles?: Readonly<Record<RoleName, RoleSpec>> | undefined;
}
