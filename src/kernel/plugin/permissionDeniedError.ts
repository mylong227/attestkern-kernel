import type { PluginPermission } from './permission.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';

export class PermissionDeniedError extends AttestError {
  public constructor(
    public readonly pluginName: string,
    public readonly missing: readonly PluginPermission[],
  ) {
    super(
      ErrorCode.PERMISSION_DENIED,
      `插件 "${String(pluginName)}" 权限未在白名单内，已拒绝: ${String(missing.join(', '))}`,
    );
  }
}
