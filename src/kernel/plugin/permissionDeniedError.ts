import type { PluginPermission } from './permission.ts';
import { OmniError, ErrorCode } from '../../contracts/errors/omniError.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

export class PermissionDeniedError extends OmniError {
  public constructor(
    public readonly pluginName: string,
    public readonly missing: readonly PluginPermission[],
  ) {
    super(
      ErrorCode.PERMISSION_DENIED,
      KernelTexts.get('permissionDeniedError.constructor.text.1', { arg0: String(pluginName), arg1: String(missing.join(', ')) }),
    );
  }
}
