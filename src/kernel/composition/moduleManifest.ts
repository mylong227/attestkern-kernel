import type { z } from 'zod';

import type { ConfigSlice } from '../config/schema/configSlice.ts';
import type { ModuleContribution } from './moduleContribution.ts';
import { contextSettingsSlice } from '../config/slices/contextSettingsSlice.ts';
import { accessPolicySlice } from '../config/slices/accessPolicySlice.ts';
import { toolSafetySlice } from '../config/slices/toolSafetySlice.ts';
import { approvalPolicySlice } from '../config/slices/approvalPolicySlice.ts';
import { auditPolicySlice } from '../config/slices/auditPolicySlice.ts';
import { agentLimitsSlice } from '../config/slices/agentLimitsSlice.ts';
import { memoryConsolidationSlice } from '../config/slices/memoryConsolidationSlice.ts';
import { spillStorageSlice } from '../config/slices/spillStorageSlice.ts';
import { costBudgetSlice } from '../config/slices/costBudgetSlice.ts';
import { runtimeLimits } from '../util/runtimeLimits.ts';
import { turnLimitsSlice } from '../config/slices/turnLimitsSlice.ts';
import { toolSettingsSlice } from '../config/slices/toolSettingsSlice.ts';
import { extensionSettingsSlice } from '../config/slices/extensionSettingsSlice.ts';
import { workspaceSkillsSlice } from '../config/slices/workspaceSkillsSlice.ts';
import { runtimePolicySlice } from '../config/slices/runtimePolicySlice.ts';
import { repoMapCacheSlice } from '../config/slices/repoMapCacheSlice.ts';
import { toolExecutionSlice } from '../config/slices/toolExecutionSlice.ts';
import { modelAccessSlice } from '../config/slices/modelAccessSlice.ts';
import { modelRoutingSlice } from '../config/slices/modelRoutingSlice.ts';

import { ToolContribution } from '../adapters/tool/toolContribution.ts';
import { StorageContribution } from '../adapters/storage/storageContribution.ts';
import { PolicySafetyContribution } from '../security/policySafetyContribution.ts';
import { ContextMemoryContribution } from '../context/contextMemoryContribution.ts';
import { ExtensionContribution } from '../plugin/extensionContribution.ts';
import { EvaluationContribution } from '../observability/evaluationContribution.ts';
import { RuntimeFlags } from '../core/runtimeFlags.ts';
import { AuditRecorderFactory } from '../receipts/auditRecorder/auditRecorderFactory.ts';
import { AuthorizationLedgerFactory } from '../receipts/authorizationLedger/authorizationLedgerFactory.ts';
import { DefaultHostFacade } from './defaultHostFacade.ts';
import { McpCtaContext } from './mcpCtaContext.ts';
import { McpToolObserverFactory } from './mcpToolObserverFactory.ts';
import { RepoMapInjectorFactory } from './repoMapInjectorFactory.ts';
import { CalibrationUnitsJournal } from '../security/calibrationUnitsJournal.ts';
import { PolicySnapshotBuilder } from '../governance/policySnapshotBuilder.ts';
import { optionalModuleKeys, ServiceKeys } from '../../contracts/ports/composition/serviceKeys.ts';

const moduleOf = (input: ModuleContribution): ModuleContribution => Object.freeze({
  ...input,
  requires: Object.freeze(input.requires),
  optionalRequires: Object.freeze(input.optionalRequires ?? []),
  configSlices: Object.freeze(input.configSlices),
  requiredPorts: Object.freeze(input.requiredPorts),
  optionalPorts: Object.freeze(input.optionalPorts),
});

/** 主运行时和子代理使用同一清单。依赖声明决定安装顺序，清单不持有服务实例。 */
export const MODULE_MANIFEST = Object.freeze([
  moduleOf({
    id: 'model-access', requires: [], configSlices: [modelAccessSlice, modelRoutingSlice],
    requiredPorts: [ServiceKeys.model], optionalPorts: [],
    installer: ctx => ({ model: ctx.port(ServiceKeys.model) }),
  }),
  moduleOf({
    id: 'cost-control', requires: ['model-access'], configSlices: [costBudgetSlice],
    requiredPorts: [], optionalPorts: [optionalModuleKeys.budgetDegrade],
    installer: ctx => ({ budgetDegrade: ctx.port(optionalModuleKeys.budgetDegrade) }),
  }),
  moduleOf({
    id: 'tools', requires: ['policy-safety'], configSlices: [runtimeLimits.slice, toolExecutionSlice, toolSettingsSlice],
    ...ToolContribution.bind(ServiceKeys.tools),
  }),
  moduleOf({
    id: 'runtime-core', requires: ['audit-receipts', 'context-memory', 'cost-control', 'extensions-autonomy', 'protocols-host'],
    optionalRequires: ['evaluation-ops'], configSlices: [runtimePolicySlice, turnLimitsSlice], requiredPorts: [], optionalPorts: [],
    installer: (_ctx, startup) => ({ flags: RuntimeFlags.resolve(startup?.flags) }),
  }),
  moduleOf({
    id: 'context-memory', requires: ['model-access', 'persistence'], configSlices: [repoMapCacheSlice, memoryConsolidationSlice, contextSettingsSlice],
    ...ContextMemoryContribution.bind(ServiceKeys.model, optionalModuleKeys.embedding, () => new RepoMapInjectorFactory()),
  }),
  moduleOf({
    id: 'persistence', requires: [], configSlices: [spillStorageSlice],
    ...StorageContribution.bind(ServiceKeys.storage),
  }),
  moduleOf({
    id: 'policy-safety', requires: [], configSlices: [approvalPolicySlice, accessPolicySlice, toolSafetySlice],
    ...PolicySafetyContribution.bind(ServiceKeys.sandbox, ServiceKeys.approvals, input => PolicySnapshotBuilder.build(input)),
  }),
  moduleOf({
    id: 'audit-receipts', requires: ['persistence', 'policy-safety'], configSlices: [auditPolicySlice],
    requiredPorts: [ServiceKeys.events], optionalPorts: [],
    installer: ctx => ({
      events: ctx.port(ServiceKeys.events),
      auditRecorderFactory: new AuditRecorderFactory(),
      authorizationLedgerFactory: new AuthorizationLedgerFactory(),
      calibrationUnitsJournal: new CalibrationUnitsJournal(),
    }),
  }),
  moduleOf({
    id: 'extensions-autonomy', requires: ['tools'], configSlices: [agentLimitsSlice, workspaceSkillsSlice, extensionSettingsSlice],
    ...ExtensionContribution.bind(optionalModuleKeys.hooks),
  }),
  moduleOf({
    id: 'evaluation-ops', requires: ['context-memory', 'tools'], configSlices: [],
    ...EvaluationContribution.bind(),
  }),
  moduleOf({
    id: 'protocols-host', requires: ['tools', 'audit-receipts'], configSlices: [],
    requiredPorts: [], optionalPorts: [],
    installer: (_ctx, startup) => ({
      host: new DefaultHostFacade(startup),
      mcpToolObserverFactory: new McpToolObserverFactory(),
      mcpCtaContext: new McpCtaContext(),
    }),
  }),
]);

/** 子代沿用主实例的观测边界，不能为每个子任务重复计量。 */
export const SUBAGENT_MODULES = Object.freeze(MODULE_MANIFEST.filter(module => module.id !== EvaluationContribution.id));

/** 不在此去重，重复归属必须由组合器拒绝。 */
export const MANIFEST_SLICES: ReadonlyArray<ConfigSlice<z.ZodType>> =
  Object.freeze(MODULE_MANIFEST.flatMap(module => module.configSlices));
