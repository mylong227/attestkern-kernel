import type { AcpElicitationAction } from "./acpElicitationAction.ts";

/** `elicitation/create` 响应：动作 + 可选的表单内容。 */
export interface AcpElicitationResponse {
  /** 用户动作。 */
  readonly action: AcpElicitationAction;
  /** accept 时的表单内容（键与 requestedSchema.properties 对应）。 */
  readonly content?: Record<string, unknown> | null;
}
