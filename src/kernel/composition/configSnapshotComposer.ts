import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { SubagentPortsShape } from '../../contracts/ports/subagent/subagentPortsShape.ts';
import type { CostBudgetConfig } from '../config/slices/costBudgetConfig.ts';
import type { ModelAccessConfig } from '../config/slices/modelAccessConfig.ts';
import { CostBudgetProjection } from '../config/slices/costBudgetProjection.ts';
import { ModelAccessProjection } from '../config/slices/modelAccessProjection.ts';
import { ConfigComposer } from './configComposer.ts';
import type { MinimumIsolation } from '../../contracts/ports/config/minimumIsolation.ts';
import { ModuleComposer } from './moduleComposer.ts';
import { MANIFEST_SLICES, MODULE_MANIFEST } from './moduleManifest.ts';
import { modulePortKeys } from '../../contracts/ports/composition/serviceKeys.ts';

import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { RuntimeStartupPolicy } from '../../contracts/ports/runtime/runtimeStartupPolicy.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import type { ToolResourceGatePort } from '../../contracts/ports/runtime/toolResourceGatePort.ts';
import { ContextPolicyConfigValidator } from '../config/contextPolicyConfigValidator.ts';
import { RetrievalContextConfigValidator } from '../config/retrievalContextConfigValidator.ts';
import { ConfigValidation } from '../config/configError/configValidation.ts';
import { runtimePolicyResolver } from '../config/runtimePolicyResolver.ts';
import type { runtimePolicySlice } from '../config/slices/runtimePolicySlice.ts';
import type { repoMapCacheSlice } from '../config/slices/repoMapCacheSlice.ts';
import { ToolExecutionProjection } from '../config/slices/toolExecutionProjection.ts';
import { contextSettingsSlice } from '../config/slices/contextSettingsSlice.ts';
import { accessPolicySlice } from '../config/slices/accessPolicySlice.ts';
import { toolSafetySlice } from '../config/slices/toolSafetySlice.ts';
import { approvalPolicySlice } from '../config/slices/approvalPolicySlice.ts';
import { turnLimitsSlice } from '../config/slices/turnLimitsSlice.ts';
import { runtimeTelemetryGuard } from '../config/runtimeTelemetryGuard.ts';
import { modelRoutingSlice } from '../config/slices/modelRoutingSlice.ts';
import { toolSettingsSlice } from '../config/slices/toolSettingsSlice.ts';
import { extensionSettingsSlice } from '../config/slices/extensionSettingsSlice.ts';
import { workspaceSkillsSlice } from '../config/slices/workspaceSkillsSlice.ts';
import { auditPolicySlice } from '../config/slices/auditPolicySlice.ts';
import type { agentLimitsSlice } from '../config/slices/agentLimitsSlice.ts';
import type { memoryConsolidationSlice } from '../config/slices/memoryConsolidationSlice.ts';
import type { spillStorageSlice } from '../config/slices/spillStorageSlice.ts';
import type { toolExecutionSlice } from '../config/slices/toolExecutionSlice.ts';
import { ConfigPolicyDefaults } from '../core/configPolicyDefaults.ts';
import { NativeTokenAccounting } from '../core/nativeTokenAccounting.ts';
import { RuntimeFlags } from '../core/runtimeFlags.ts';
import { runtimeLimits } from '../util/runtimeLimits.ts';
import { ToolIntentPolicy } from '../util/toolIntentPolicy.ts';
import { RepoMapInjectorFactory } from './repoMapInjectorFactory.ts';

// 分步创建 Runtime 时按配置实例传递，不进入公开配置字段或 JSON。
const startupKey = Symbol('runtimeStartupPolicy');

/** 只复制声明式配置。模型、存储、回调等宿主端口保持原有身份与生命周期。 */
const copyValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return Object.freeze(value.map(copyValue));
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyValue(item)])));
};

// 仅投影宿主显式提供的键。切片形状决定字段集合，缺省键不能覆盖装配器原有的缺省行为。
const explicitValues = <Key extends keyof AttestConfig>(input: AttestConfig, shape: Record<Key, object>) =>
  Object.fromEntries((Object.keys(shape) as Key[])
    .filter(key => Object.hasOwn(input, key))
    .map(key => [key, input[key]]));

// 供已解析配置及工作区重基保留的声明值。装配产物、凭据和独立生命周期的资源禁止整包展开。
const declarationKeys = [
  'allowWorkspaceSkills', 'providerPresets', 'turnCostEnvelopeUsd', 'reasoning',
  'runtimeTelemetry', 'selfVerify', 'mcpTasks', 'mcpCta', 'compactionMaxTokens', 'compactionKeepRecent',
  'compactionDeterministicShrink', 'fragments', 'native', 'evolution', 'evolutionRlvr', 'ssrfPolicy',
  'rbac', 'decisionEngine', 'media', 'plugin', 'capability', 'limits', 'mcpServers', 'interjection',
  'contextPolicy', 'retrievalContext', 'authZenPolicy', 'promptInjectionGuardWeakPolicy', 'promptInjectionGuardThresholds',
] as const satisfies readonly (keyof AttestConfig & keyof ResolvedConfig)[];

// 只传递父子必须共享的声明与端口。工作区、工具、模型、存储和执行状态由各自的装配器决定。
const inheritedKeys = [
  'longTermMemoryScope', 'delegation', 'delegationSigner', 'delegationPrincipal', 'delegationTrust',
  'delegationRevocations', 'delegationUsage', 'auditRecords', 'auditPrincipal', 'ctaMode', 'ctaStepUp',
  'effectJournal', 'turnTokenBudget',
] as const satisfies readonly (keyof AttestConfig & keyof ResolvedConfig & keyof SubagentPortsShape)[];

const valueKeys = [
  'limits', 'fragments', 'deferredTools', 'contextPolicy', 'retrievalContext', 'semanticRecall',
  'rbac', 'modelRouter', 'routePricing', 'providerPresets', 'capflow', 'ssrfPolicy', 'interjection',
  'decisionEngine', 'evolutionRlvr', 'promptInjectionGuardThresholds', 'media',
  'plugin', 'capability', 'mcpServers', 'toolCache', 'lspServer',
] as const satisfies readonly (keyof AttestConfig)[];

/** 启动时组合所有已登记切片。旧字段只投影显式输入，装配器直接使用切片结果。 */
export class ConfigSnapshotComposer {
  private constructor() {}

  public static copy<T extends Partial<AttestConfig>>(input: T): Readonly<T> {
    const copy = { ...input };
    // 自验策略只含标量和宿主端口。复制策略，但不深拷贝或冻结端口的运行状态。
    if (input.selfVerify) Object.assign(copy, { selfVerify: Object.freeze({ ...input.selfVerify }) });
    for (const key of valueKeys) {
      if (Object.hasOwn(copy, key)) Object.assign(copy, { [key]: copyValue(copy[key]) });
    }
    return Object.freeze(copy);
  }

  public static maxSteps(value: number | undefined, env: Readonly<NodeJS.ProcessEnv>): number {
    if (value !== undefined) return value;
    return ConfigValidation.readMaxSteps(env) ?? ConfigPolicyDefaults.maxSteps;
  }

  public static apply(partial: AttestConfig): AttestConfig {
    return ConfigSnapshotComposer.compose(partial, {}).legacy;
  }

  public static compose(partial: AttestConfig, environment: Readonly<NodeJS.ProcessEnv>, minimumIsolation?: MinimumIsolation) {
    new ModuleComposer(MODULE_MANIFEST, modulePortKeys, MANIFEST_SLICES).validate();
    const env = Object.isFrozen(environment) ? environment : Object.freeze({ ...environment });
    runtimePolicyResolver.validateStartup(env);
    const { minimumIsolation: _hostIsolation, ...sdkSafety } = toolSafetySlice.schema.shape;
    const parsed = new ConfigComposer(MANIFEST_SLICES).compose({
      modelAccess: ModelAccessProjection.rawOf(partial),
      modelRouting: explicitValues(partial, modelRoutingSlice.schema.shape),
      costBudget: CostBudgetProjection.rawOf(partial),
      limits: runtimeLimits.inputs(partial.limits, env),
      contextSettings: explicitValues(partial, contextSettingsSlice.schema.shape),
      approvalPolicy: explicitValues(partial, approvalPolicySlice.schema.shape),
      accessPolicy: explicitValues(partial, accessPolicySlice.schema.shape),
      toolSafety: { ...explicitValues(partial, sdkSafety), ...(minimumIsolation === undefined ? {} : { minimumIsolation }) },
      turnLimits: explicitValues(partial, turnLimitsSlice.schema.shape),
      toolSettings: explicitValues(partial, toolSettingsSlice.schema.shape),
      extensionSettings: explicitValues(partial, extensionSettingsSlice.schema.shape),
      workspaceSkills: explicitValues(partial, workspaceSkillsSlice.schema.shape),
      auditPolicy: explicitValues(partial, auditPolicySlice.schema.shape),
      agentLimits: {
        subagentMaxDepth: partial.subagentMaxDepth,
        subagentConcurrency: partial.subagentConcurrency,
        subagentMaxSteps: partial.subagentMaxSteps,
        goalMaxIterations: partial.goalMaxIterations,
      },
      memoryConsolidation: {
        memoryConsolidate: partial.memoryConsolidate,
        memoryConsolidateMaxFacts: partial.memoryConsolidateMaxFacts,
      },
      spillStorage: {
        spillAdapter: partial.spillAdapter,
        spillMaxFiles: partial.spillMaxFiles,
      },
      toolExecution: ToolExecutionProjection.rawOf(partial),
      runtimePolicy: runtimePolicyResolver.rawOf(env),
      repoMapCache: RepoMapInjectorFactory.rawOf(env),
    });
    const modelAccess = parsed.modelAccess as ModelAccessConfig;
    const modelRouting = parsed.modelRouting as ReturnType<typeof modelRoutingSlice.parse>;
    const costBudget = parsed.costBudget as CostBudgetConfig;
    const limits = parsed.limits as ReturnType<typeof runtimeLimits.resolve>;
    const contextSettings = parsed.contextSettings as ReturnType<typeof contextSettingsSlice.parse>;
    const approvalPolicy = parsed.approvalPolicy as ReturnType<typeof approvalPolicySlice.parse>;
    const accessPolicy = parsed.accessPolicy as ReturnType<typeof accessPolicySlice.parse>;
    const { minimumIsolation: isolation, ...toolSafety } = parsed.toolSafety as ReturnType<typeof toolSafetySlice.parse>;
    const turnLimits = parsed.turnLimits as ReturnType<typeof turnLimitsSlice.parse>;
    const toolSettings = parsed.toolSettings as ReturnType<typeof toolSettingsSlice.parse>;
    const extensionSettings = parsed.extensionSettings as ReturnType<typeof extensionSettingsSlice.parse>;
    const workspaceSkills = parsed.workspaceSkills as ReturnType<typeof workspaceSkillsSlice.parse>;
    const auditPolicy = parsed.auditPolicy as ReturnType<typeof auditPolicySlice.parse>;
    const agentLimits = parsed.agentLimits as ReturnType<typeof agentLimitsSlice.parse>;
    const memoryConsolidation = parsed.memoryConsolidation as ReturnType<typeof memoryConsolidationSlice.parse>;
    const spillStorage = parsed.spillStorage as ReturnType<typeof spillStorageSlice.parse>;
    const execution = parsed.toolExecution as ReturnType<typeof toolExecutionSlice.parse>;
    const policy = parsed.runtimePolicy as ReturnType<typeof runtimePolicySlice.parse>;
    const cache = parsed.repoMapCache as ReturnType<typeof repoMapCacheSlice.parse>;
    const legacy = ConfigSnapshotComposer.copy({
      ...partial, ...contextSettings, ...approvalPolicy, ...accessPolicy, ...toolSafety, ...auditPolicy,
      ...modelRouting, ...toolSettings, ...extensionSettings, ...workspaceSkills,
      // 其余显式输入仅校验，不把切片缺省值写回旧配置。
      ...(partial.costBudgetUsd === undefined ? {} : { costBudgetUsd: costBudget.costBudgetUsd }),
    });
    runtimeTelemetryGuard.validate(legacy.runtimeTelemetry);
    const context = ContextPolicyConfigValidator.resolve(contextSettings.contextPolicy);
    const startup: RuntimeStartupPolicy = {
      envSnapshot: env,
      slices: parsed,
      flags: Object.freeze(new RuntimeFlags(env, policy)),
      intentPolicyMode: ToolIntentPolicy.modeOf(env[ENV.intentPolicy]),
      repoMapInjectorFactory: Object.freeze(new RepoMapInjectorFactory(env, cache)),
      contextPolicy: Object.freeze({
        degradeLadder: Object.freeze(context.degradeLadder),
        cacheGuard: Object.freeze(context.cacheGuard),
      }),
      retrievalContextPolicy: Object.freeze(RetrievalContextConfigValidator.resolve(contextSettings.retrievalContext)),
      httpMaxConnections: limits.http.maxConnections,
      toolCallTimeoutMs: execution.toolCallTimeoutMs,
      nativeTokenAccounting: contextSettings.nativeTokenAccounting ?? NativeTokenAccounting.resolveFlag(env[ENV.nativeTokenAccounting]),
      approvalSuspend: approvalPolicy.approvalSuspend ?? (env[ENV.approvalSuspend] === '1' || undefined),
      approvalResumeTtlMs: approvalPolicy.approvalResumeTtlMs,
    };
    // 子代端口可被宿主记录，完整进程环境不能随端口序列化。
    Object.defineProperty(startup, 'envSnapshot', { enumerable: false });
    Object.defineProperty(startup, 'slices', { enumerable: false });
    return Object.freeze({
      legacy, modelAccess, costBudget, limits, execution, turnLimits, agentLimits, memoryConsolidation, spillStorage,
      minimumIsolation: isolation,
      startup: Object.freeze(startup),
    });
  }

  public static declarations(input: AttestConfig) {
    return Object.fromEntries(declarationKeys.map(key => [key, input[key]])) as
      Pick<AttestConfig, typeof declarationKeys[number]>;
  }

  /** 父级保留原有可枚举字段，子代只接收有值的项。两者均保留显式 false 和 0。 */
  public static inherited(
    input: Pick<SubagentPortsShape, typeof inheritedKeys[number]>,
    target: 'parent' | 'child',
  ) {
    const entries = inheritedKeys.map(key => [key, input[key]] as const);
    const selected = target === 'parent' ? entries : entries.filter(([, value]) => value !== undefined);
    return Object.fromEntries(selected) as Pick<SubagentPortsShape, typeof inheritedKeys[number]>;
  }

  public static bind(
    config: ResolvedConfig,
    startup: RuntimeStartupPolicy,
    toolResourceGate: ToolResourceGatePort,
  ): ResolvedConfig {
    Object.defineProperty(config, startupKey, { value: Object.freeze({ startup, toolResourceGate }) });
    return ConfigSections.freeze(config);
  }

  public static startupOf(config: ResolvedConfig & {
    readonly [startupKey]?: { readonly startup: RuntimeStartupPolicy; readonly toolResourceGate: ToolResourceGatePort };
  }) {
    return config[startupKey];
  }
}
