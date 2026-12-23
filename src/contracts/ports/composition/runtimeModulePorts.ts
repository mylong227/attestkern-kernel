import type { AttestRuntime } from './attestRuntime.ts';

/** 清单负责装配的具名端口。手工构造的 AttestRuntime 可以省略的安全端口在生产装配中必须存在。 */
export type RuntimeModulePorts = {
  readonly [K in
    | 'flags' | 'model' | 'tools' | 'storage' | 'events' | 'sandbox' | 'approvals'
    | 'auditRecorderFactory' | 'authorizationLedgerFactory' | 'policySnapshotBuilder'
    | 'calibrationUnitsJournal' | 'taintEvaluator' | 'ctaAttestationBuilder'
    | 'delegationChain' | 'conformalSnapshotId' | 'retrievalContextSupplyFactory'
    | 'repoMapInjectorFactory' | 'host' | 'mcpToolObserverFactory' | 'mcpCtaContext'
  ]: NonNullable<AttestRuntime[K]>;
} & Pick<AttestRuntime, 'budgetDegrade' | 'embedding' | 'hooks' | 'contextCacheReadout' | 'toolResultBudgetReadout'>;
