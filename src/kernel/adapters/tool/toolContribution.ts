import type { ModuleBinding } from '../../../contracts/ports/composition/moduleBinding.ts';
import type { RuntimeModulePorts } from '../../../contracts/ports/composition/runtimeModulePorts.ts';
import type { ServiceKeyLike } from '../../../contracts/ports/runtime/serviceKeyLike.ts';

/** 工具模块提供同一个宿主端口，执行授权仍由统一工具链负责。 */
export class ToolContribution {
  public static bind(tools: ServiceKeyLike<RuntimeModulePorts['tools']>): ModuleBinding<'tools'> {
    return {
      requiredPorts: [tools], optionalPorts: [],
      installer: context => ({ tools: context.port(tools) }),
    };
  }

  public static accepts(tools: RuntimeModulePorts['tools'] | undefined): boolean {
    return typeof tools?.list === 'function' && typeof tools.execute === 'function' &&
      (tools.listDirect === undefined || typeof tools.listDirect === 'function') &&
      (tools.unregister === undefined || typeof tools.unregister === 'function') &&
      (tools.lastFailure === undefined || typeof tools.lastFailure === 'function');
  }
}
