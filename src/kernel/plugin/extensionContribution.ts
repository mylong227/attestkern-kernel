import type { ModuleBinding } from '../../contracts/ports/composition/moduleBinding.ts';
import type { RuntimeModulePorts } from '../../contracts/ports/composition/runtimeModulePorts.ts';
import type { ServiceKeyLike } from '../../contracts/ports/runtime/serviceKeyLike.ts';

/** 宿主可省略扩展钩子，已安装的钩子必须支持注册及成对执行。 */
export class ExtensionContribution {
  public static bind(hooks: ServiceKeyLike<RuntimeModulePorts['hooks']>): ModuleBinding<'hooks'> {
    return {
      requiredPorts: [], optionalPorts: [hooks],
      installer: context => ({ hooks: context.port(hooks) }),
    };
  }

  public static accepts(hooks: RuntimeModulePorts['hooks']): boolean {
    return hooks === undefined || (typeof hooks?.add === 'function' &&
      typeof hooks.pre === 'function' && typeof hooks.post === 'function');
  }
}
