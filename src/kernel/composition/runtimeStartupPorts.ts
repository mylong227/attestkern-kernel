import type { ModelPort } from '../../contracts/ports/model/model.ts';
import type { RuntimeStartupPolicy } from '../../contracts/ports/runtime/runtimeStartupPolicy.ts';
import { RuntimeFlags } from '../core/runtimeFlags.ts';
import { AuditRecorderFactory } from '../receipts/auditRecorder/auditRecorderFactory.ts';
import { AuthorizationLedgerFactory } from '../receipts/authorizationLedger/authorizationLedgerFactory.ts';
import { DefaultHostFacade } from './defaultHostFacade.ts';
import { McpCtaContext } from './mcpCtaContext.ts';
import { McpToolObserverFactory } from './mcpToolObserverFactory.ts';
import { RepoMapInjectorFactory } from './repoMapInjectorFactory.ts';
import { RetrievalContextSupplyFactory } from './retrievalContextSupplyFactory.ts';

/** 主实例与子代共用启动策略，各自持有审计和检索端口。 */
export class RuntimeStartupPorts {
  public static assemble(startup: RuntimeStartupPolicy | undefined, model: ModelPort) {
    return {
      envSnapshot: startup?.envSnapshot ?? Object.freeze({}),
      flags: RuntimeFlags.resolve(startup?.flags),
      host: new DefaultHostFacade(startup),
      contextPolicy: startup?.contextPolicy,
      retrievalContextPolicy: startup?.retrievalContextPolicy,
      retrievalContextSupplyFactory: new RetrievalContextSupplyFactory(model),
      repoMapInjectorFactory: startup?.repoMapInjectorFactory ?? new RepoMapInjectorFactory(),
      auditRecorderFactory: new AuditRecorderFactory(),
      authorizationLedgerFactory: new AuthorizationLedgerFactory(),
      mcpToolObserverFactory: new McpToolObserverFactory(),
      mcpCtaContext: new McpCtaContext(),
    };
  }
}
