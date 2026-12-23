import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { ServiceKeyLike } from '../../contracts/ports/runtime/serviceKeyLike.ts';
import type { RuntimeStartupPolicy } from '../../contracts/ports/runtime/runtimeStartupPolicy.ts';
import { ToolContribution } from '../adapters/tool/toolContribution.ts';
import { StorageContribution } from '../adapters/storage/storageContribution.ts';
import { PolicySafetyContribution } from '../security/policySafetyContribution.ts';
import { ContextMemoryContribution } from '../context/contextMemoryContribution.ts';
import { ExtensionContribution } from '../plugin/extensionContribution.ts';
import { EvaluationContribution } from '../observability/evaluationContribution.ts';
import { Container } from './container.ts';
import { ModuleComposer } from './moduleComposer.ts';
import { MANIFEST_SLICES, MODULE_MANIFEST } from './moduleManifest.ts';
import type { ModuleContribution } from './moduleContribution.ts';
import type { RuntimeModulePorts } from '../../contracts/ports/composition/runtimeModulePorts.ts';
import { modulePortKeys, ServiceKeys } from '../../contracts/ports/composition/serviceKeys.ts';

/** 主实例与子代理共用安装顺序，各自持有装配结果。 */
export class RuntimeStartupPorts {
  private readonly composer: ModuleComposer;
  private readonly evaluationEnabled: boolean;

  public constructor(manifest: readonly ModuleContribution[] = MODULE_MANIFEST) {
    this.evaluationEnabled = manifest.some(entry => entry.id === EvaluationContribution.id);
    this.composer = new ModuleComposer(manifest, modulePortKeys, MANIFEST_SLICES);
  }

  public assemble(startup: RuntimeStartupPolicy | undefined, config: ResolvedConfig) {
    const portOf = <T>(token: ServiceKeyLike<T> & { readonly read?: (input: ResolvedConfig) => T }): T => {
      if (!token.read) throw new AttestError(ErrorCode.NOT_CONFIGURED, `端口缺少选择器: ${token.name}`);
      return token.read(config);
    };
    const { ports } = this.composer.install(startup?.slices ?? Object.freeze({}), portOf, startup);
    this.assertReady(ports);
    // 只将公开的六个基础端口交给扩展 SPI。内核使用上面的具名贡献。
    const container = new Container();
    container.register(ServiceKeys.model, ports.model);
    container.register(ServiceKeys.storage, ports.storage);
    container.register(ServiceKeys.tools, ports.tools);
    container.register(ServiceKeys.sandbox, ports.sandbox);
    container.register(ServiceKeys.approvals, ports.approvals);
    container.register(ServiceKeys.events, ports.events);
    return {
      ...ports,
      container,
      envSnapshot: startup?.envSnapshot ?? Object.freeze({}),
      contextPolicy: startup?.contextPolicy,
      retrievalContextPolicy: startup?.retrievalContextPolicy,
    };
  }

  private assertReady(ports: Partial<RuntimeModulePorts>): asserts ports is RuntimeModulePorts {
    const checks = {
      flags: typeof ports.flags?.trustedMemoryOnly === 'boolean',
      ...EvaluationContribution.checks(ports, this.evaluationEnabled),
      model: typeof ports.model?.generate === 'function',
      storage: StorageContribution.accepts(ports.storage),
      events: typeof ports.events?.emit === 'function',
      tools: ToolContribution.accepts(ports.tools),
      ...PolicySafetyContribution.checks(ports),
      auditRecorderFactory: typeof ports.auditRecorderFactory?.fromSink === 'function',
      authorizationLedgerFactory: typeof ports.authorizationLedgerFactory?.open === 'function',
      calibrationUnitsJournal: typeof ports.calibrationUnitsJournal?.commit === 'function',
      ...ContextMemoryContribution.checks(ports),
      mcpToolObserverFactory: typeof ports.mcpToolObserverFactory?.create === 'function',
      mcpCtaContext: typeof ports.mcpCtaContext?.fetch === 'function',
      host: ports.host?.auth !== undefined && ports.host?.ports !== undefined,
      hooks: ExtensionContribution.accepts(ports.hooks),
      budgetDegrade: ports.budgetDegrade === undefined || typeof ports.budgetDegrade?.shouldDegrade === 'boolean',
    } satisfies Record<keyof RuntimeModulePorts, boolean>;
    for (const [name, valid] of Object.entries(checks)) {
      if (!valid) throw new AttestError(ErrorCode.NOT_CONFIGURED, `启动端口缺失或类型错误: ${name}`);
    }
  }
}
