import type { RoleDenialCode } from "./roleDenialCode.ts";

/** 单次裁决结论。 */
export type RoleDecision =
  | { readonly allow: true }
  | {
      /** 拒绝。 */
      readonly allow: false;
      /** **可机读**拒因码（日志/告警/门禁据此分流，不靠解析人话）。 */
      readonly code: RoleDenialCode;
      /** 可读原因（点名角色 / 工具 / 缺什么）。 */
      readonly reason: string;
    };
