import type { ModuleBinding } from '../../../contracts/ports/composition/moduleBinding.ts';
import type { RuntimeModulePorts } from '../../../contracts/ports/composition/runtimeModulePorts.ts';
import type { ServiceKeyLike } from '../../../contracts/ports/runtime/serviceKeyLike.ts';

/** 保持存储的引用与持有者，拒绝声明原子追加却只能全量写入的后端。 */
export class StorageContribution {
  public static bind(storage: ServiceKeyLike<RuntimeModulePorts['storage']>): ModuleBinding<'storage'> {
    return {
      requiredPorts: [storage], optionalPorts: [],
      installer: context => ({ storage: context.port(storage) }),
    };
  }

  public static accepts(storage: RuntimeModulePorts['storage'] | undefined): boolean {
    return typeof storage?.load === 'function' && typeof storage.save === 'function' &&
      (storage.atomicAppend === undefined || typeof storage.atomicAppend === 'boolean') &&
      (storage.append === undefined ? !storage.atomicAppend : typeof storage.append === 'function') &&
      (storage.withSessionLock === undefined || typeof storage.withSessionLock === 'function') &&
      (storage.reserveCreation === undefined || typeof storage.reserveCreation === 'function') &&
      (storage.persistedView === undefined || typeof storage.persistedView === 'function') &&
      (storage.writeSummary === undefined || typeof storage.writeSummary === 'function') &&
      (storage.listSessions === undefined || typeof storage.listSessions === 'function') &&
      (storage.journalCodec === undefined || (typeof storage.journalCodec?.encode === 'function' &&
        typeof storage.journalCodec.decode === 'function')) &&
      (storage.close === undefined || typeof storage.close === 'function');
  }
}
