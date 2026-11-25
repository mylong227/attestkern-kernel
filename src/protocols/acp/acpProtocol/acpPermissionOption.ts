import type { AcpPermissionOptionKind } from "./acpPermissionOptionKind.ts";

/** 权限选项。 */
export interface AcpPermissionOption {
  /** 选项 id（Client 回传）。 */
  readonly optionId: string;
  /** 展示名称。 */
  readonly name: string;
  /** 选项类别。 */
  readonly kind: AcpPermissionOptionKind;
}
