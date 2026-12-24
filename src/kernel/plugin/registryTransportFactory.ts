import { log } from '../util/api/logging.ts';
import { RuntimeFlags } from '../core/api/policy.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import { RegistryTransport } from './registryTransport.ts';

/** 注册表在构造时固定上限。独立调用旧接口时，以本次调用为边界。 */
class RegistryTransportFactory {
  public create(env: NodeJS.ProcessEnv = adapterEnvironment.current()): RegistryTransport {
    const bytes = RuntimeFlags.intEnv('ATTESTKERN_REGISTRY_MAX_RESPONSE_BYTES', 16 * 1024 * 1024, 1, env, log);
    return new RegistryTransport(bytes);
  }
}

export const registryTransports = new RegistryTransportFactory();
