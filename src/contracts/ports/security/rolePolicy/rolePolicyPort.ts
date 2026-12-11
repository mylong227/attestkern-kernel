import type { ToolCall } from '../../tool/tool/toolCall.ts';
import type { RoleName } from './roleName.ts';
import type { RoleDecision } from "./roleDecision.ts";

/** 角色策略端口。 */
export interface RolePolicyPort {
  /**
   * 裁决某角色能否调用某工具。
   * @param role 角色名（来自配置；未知即拒）
   * @param call 待裁决的工具调用
   * @returns 放行或带原因的拒绝
   */
  decide(role: RoleName, call: ToolCall): RoleDecision;
  /**
   * 当前生效角色的能力摘要（供 CLI / 治理台展示"这个角色能干什么"）。
   * @param role 角色名
   * @returns 允许与拒绝的模式列表；未知角色为空
   */
  describe(role: RoleName): { readonly allow: readonly string[]; readonly deny: readonly string[] };
}
