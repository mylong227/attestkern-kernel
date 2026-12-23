import type { ModuleBinding } from '../../contracts/ports/composition/moduleBinding.ts';
import type { RuntimeModulePorts } from '../../contracts/ports/composition/runtimeModulePorts.ts';
import type { ServiceKeyLike } from '../../contracts/ports/runtime/serviceKeyLike.ts';
import { RetrievalContextSupplyFactory } from './retrievalContextSupplyFactory.ts';

/** 检索沿用模型访问端口，代码图由启动层提供已解析的策略。 */
export class ContextMemoryContribution {
  public static bind(
    model: ServiceKeyLike<RuntimeModulePorts['model']>,
    embedding: ServiceKeyLike<RuntimeModulePorts['embedding']>,
    createRepoMap: () => RuntimeModulePorts['repoMapInjectorFactory'],
  ): ModuleBinding<keyof ReturnType<typeof ContextMemoryContribution.checks>> {
    return {
      requiredPorts: [model], optionalPorts: [embedding],
      installer: (context, startup) => ({
        embedding: context.port(embedding),
        retrievalContextSupplyFactory: new RetrievalContextSupplyFactory(context.port(model)),
        repoMapInjectorFactory: startup?.repoMapInjectorFactory ?? createRepoMap(),
      }),
    };
  }

  public static checks(ports: Partial<Pick<RuntimeModulePorts, 'embedding' | 'retrievalContextSupplyFactory' | 'repoMapInjectorFactory'>>) {
    return {
      embedding: ports.embedding === undefined || typeof ports.embedding?.embed === 'function',
      retrievalContextSupplyFactory: typeof ports.retrievalContextSupplyFactory?.create === 'function',
      repoMapInjectorFactory: typeof ports.repoMapInjectorFactory?.create === 'function',
    };
  }
}
