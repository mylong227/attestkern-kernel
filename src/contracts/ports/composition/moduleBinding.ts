import type { RuntimeModulePorts } from './runtimeModulePorts.ts';
import type { ModuleContext } from './moduleContext.ts';
import type { RuntimeStartupPolicy } from '../runtime/runtimeStartupPolicy.ts';
import type { ServiceKeyLike } from '../runtime/serviceKeyLike.ts';

/** 模块入口只声明自己消费的令牌和实际交付的端口。 */
export interface ModuleBinding<K extends keyof RuntimeModulePorts> {
  readonly requiredPorts: readonly ServiceKeyLike<unknown>[];
  readonly optionalPorts: readonly ServiceKeyLike<unknown>[];
  readonly installer: (context: ModuleContext, startup?: RuntimeStartupPolicy) => Pick<RuntimeModulePorts, K>;
}
